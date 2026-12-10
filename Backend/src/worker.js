// SPDX-License-Identifier: AGPL-3.0-or-later
import "dotenv/config";
import { Worker } from "bullmq";
import { fullSyncItem, syncTransactions, syncHoldings, ensureRecurringOccurrences } from "./sync.js";
import { decrypt } from "./crypto.js";
import { query, queryOne, pool } from "./db.js";
import { sendMail } from "./mailer.js";
import { generateNotifications, notifyStaleMarkedPresent } from "./notification-engine.js";
import { refreshUserBillCycles } from "./bill-utils.js";
import { refreshAllAssetsForUser } from "./routes/assets.js";
import { syncQueue } from "./queue.js";
import { getSyncIntervalMinutes } from "./app-settings.js";
import { runRulesForTrigger } from "./automation-engine.js";
import { getMasterPeriod, getPastPeriods, isoDate } from "./budget-utils.js";
// Register every automation action with the engine so sync-time
// runRulesForTrigger() calls in sync.js can dispatch.
import "./automation-actions.js";

const connection = {
  host: process.env.REDIS_HOST || "redis",
  port: Number(process.env.REDIS_PORT || 6379),
};

// Sync interval is now stored in the `app_settings` table so an admin can
// change it without restarting the worker. The value falls back to
// SYNC_INTERVAL_MINUTES env when the row is missing. The worker still
// needs a restart for the new schedule to be picked up (we sweep + reseed
// repeatables on every startup); a future enhancement could subscribe to
// a Redis pub/sub channel for live updates.

async function schedulePeriodic() {
  // BullMQ repeatable jobs are keyed by a hash of their full schedule
  // signature (name + interval + jobId). If we just `add()` with a new
  // `repeat.every`, BullMQ will register a SECOND schedule alongside
  // the old one — both would fire forever. Sweep first, then re-add.
  const existing = await syncQueue.getRepeatableJobs();
  for (const r of existing) {
    if (r.name === "periodic-full-sync"
        || r.name === "daily-notifications"
        || r.name === "audit-log-cleanup"
        || r.name === "automation-history-cleanup") {
      await syncQueue.removeRepeatableByKey(r.key);
    }
  }

  // Manual-only mode short-circuit — mirrors the /api/plaid/* route
  // gate in auth.js. Same env-var logic (explicit false or missing
  // credentials disables). Skipping the schedule keeps the worker from
  // trying to hit Plaid every N minutes for connections that don't
  // exist. Notifications + bill cycles + asset refresh still run.
  const plaidEnabled = (() => {
    const raw = process.env.PLAID_ENABLED;
    const hasCreds = !!(process.env.PLAID_CLIENT_ID && process.env.PLAID_SECRET);
    if (raw === undefined || raw === "") return hasCreds;
    return String(raw).toLowerCase() === "true" && hasCreds;
  })();

  const intervalMin = await getSyncIntervalMinutes();
  if (plaidEnabled) {
    await syncQueue.add(
      "periodic-full-sync",
      { kind: "periodic" },
      { repeat: { every: intervalMin * 60 * 1000 }, jobId: "periodic-full-sync" }
    );
    console.log(`Scheduled periodic full sync every ${intervalMin} min.`);
  } else {
    console.log("Plaid disabled (manual-only mode) — periodic-full-sync not scheduled.");
  }
  // Notification sweeps run at three points every day, matching the
  // Federal Reserve's ACH submission windows (approx 10:30 AM, 2:45 PM,
  // 4:45 PM ET — rounded to :00 for cron sanity) and extended to
  // Sat/Sun since Coinvane cares about budget/bill/goal alerts on
  // weekends even though ACH doesn't. The push-fanout dedup (see
  // notification-engine) keeps us from double-alerting the same type
  // across runs, so 3x/day is a coverage improvement, not spam.
  //   * Cron minutes+hours are in the WORKER container's local timezone.
  //     Set TZ in docker-compose if you need to pin this to ET/etc;
  //     otherwise it inherits the container's default (usually UTC).
  await syncQueue.add(
    "daily-notifications",
    { kind: "notifications" },
    { repeat: { pattern: "0 10,14,16 * * *" }, jobId: "daily-notifications" }
  );
  // Audit log gets pruned to a rolling 48h window so the table never grows
  // unbounded and the admin viewer stays cheap to query.
  await syncQueue.add(
    "audit-log-cleanup",
    { kind: "audit-cleanup" },
    { repeat: { pattern: "0 * * * *" }, jobId: "audit-log-cleanup" }
  );
  // Automation history retention. User-facing personal log so we're more
  // generous than the admin audit log: 30 days for non-error rows, and
  // 90 days for errors that the user has ACKNOWLEDGED (unacknowledged
  // errors stay indefinitely — they represent an unresolved sticky
  // pill on a transaction, and vanishing that from under the user
  // silently would be worse than the retention cost).
  await syncQueue.add(
    "automation-history-cleanup",
    { kind: "automation-cleanup" },
    { repeat: { pattern: "0 3 * * *" }, jobId: "automation-history-cleanup" }
  );
}

new Worker("sync", async (job) => {
  const { userId, itemId, kind } = job.data;

  if (kind === "periodic") {
    const items = await query("SELECT id, user_id, institution_name FROM plaid_items");
    for (const it of items) {
      try {
        const r = await fullSyncItem(it.user_id, it.id);
        // Log pending vs posted counts so the user can verify pending
        // transactions are actually arriving from each bank. If a bank
        // consistently shows `pending: 0` it likely doesn't push pending
        // to Plaid before posting — a bank-side limitation, not a bug.
        const t = r?.transactions || {};
        console.log(
          `[sync] item=${it.id} (${it.institution_name || "?"}) ` +
          `added=${t.added ?? 0} (posted=${t.posted ?? 0}, pending=${t.pending ?? 0}) ` +
          `modified=${t.modified ?? 0} removed=${t.removed ?? 0}`
        );
      } catch (e) {
        console.error(`periodic sync failed for item ${it.id}:`, e.message);
      }
    }
    return { ok: true, count: items.length };
  }

  if (kind === "notifications") {
    const users = await query("SELECT id FROM users");
    for (const u of users) {
      try { await generateNotifications(u.id); }
      catch (e) { console.error(`notifications failed for user ${u.id}:`, e.message); }
      // Stale marked-present credits — fires one in-app + push per row
      // once per row-lifetime, past the user's chosen day threshold.
      // Silent-fail so a notification hiccup doesn't block the rest
      // of the batch.
      try { await notifyStaleMarkedPresent(u.id); }
      catch (e) { console.error(`stale marked-present notif failed for user ${u.id}:`, e.message); }
      // Same 8 AM cron drives per-user daily automation checks so
      // low-balance / scheduled-miss / CC-utilization rules run once
      // a day regardless of sync cadence. Empty context; the alert
      // actions scan the DB themselves.
      try { await runRulesForTrigger(u.id, "daily_check", {}); }
      catch (e) { console.error(`daily automations failed for user ${u.id}:`, e.message); }

      // Roll every active bill forward to its current cycle. Idempotent
      // and silent-fail so a malformed bill can't stop the batch.
      try { await refreshUserBillCycles(u.id); }
      catch (e) { console.error(`bill cycle refresh failed for user ${u.id}:`, e.message); }

      // Ensure the next ~6 months of recurring scheduled income exist so
      // cashflow forecast + budget expected-income totals stay populated
      // even when Plaid adoption hasn't happened yet.
      try { await ensureRecurringOccurrences(u.id); }
      catch (e) { console.error(`recurring occurrences failed for user ${u.id}:`, e.message); }

      // Depreciate/appreciate every user asset once a day so the Net
      // Worth chart doesn't need a manual click for the drift to keep
      // showing. Manual (method='none') assets are left alone.
      try { await refreshAllAssetsForUser(u.id); }
      catch (e) { console.error(`asset refresh failed for user ${u.id}:`, e.message); }

      // Period-rollover detection. Fire period_rolled_over EXACTLY ONCE
      // per master-period boundary per user, no matter how often this
      // cron runs (also survives worker restarts). We compare the current
      // master-period start to the last one we recorded on the user row:
      //   - equal → nothing crossed, skip
      //   - null  → first-ever run, just seed without firing (avoids a
      //             bogus rollover on brand-new users)
      //   - differ→ a boundary was crossed; fire, then stamp the new
      //             start on the user row
      // Context payload gives rules access to previous + current period
      // bounds so rollover_unused_budget can compute leftover for the
      // period that just ended.
      try {
        const master = await getMasterPeriod(u.id);
        const currentStart = master.startStr;
        const usr = await queryOne(
          "SELECT last_budget_period_processed FROM users WHERE id = ?",
          [u.id]
        );
        const last = usr?.last_budget_period_processed
          ? (usr.last_budget_period_processed instanceof Date
              ? isoDate(usr.last_budget_period_processed)
              : String(usr.last_budget_period_processed).slice(0, 10))
          : null;
        if (last === null) {
          await query(
            "UPDATE users SET last_budget_period_processed = ? WHERE id = ?",
            [currentStart, u.id]
          );
        } else if (last !== currentStart) {
          // Determine the previous period bounds by asking the master-period
          // helper for the last 2 periods and grabbing the earlier one.
          const past = getPastPeriods(
            master.period, master.periodStart, master.periodDays,
            2, undefined, master.weekStart
          );
          const prev = past[past.length - 2] || past[0]; // fallback safe
          await runRulesForTrigger(u.id, "period_rolled_over", {
            previousPeriodStart: isoDate(prev.start),
            previousPeriodEnd:   isoDate(prev.end),
            currentPeriodStart:  currentStart,
            currentPeriodEnd:    master.endStr,
          });
          await query(
            "UPDATE users SET last_budget_period_processed = ? WHERE id = ?",
            [currentStart, u.id]
          );
        }
      } catch (e) {
        console.error(`period_rolled_over failed for user ${u.id}:`, e.message);
      }
    }
    return { ok: true };
  }

  if (kind === "automation-cleanup") {
    // Non-error + acknowledged-error retention. Unacknowledged errors are
    // KEPT so the user can still find the row that surfaced their sticky
    // transaction pill.
    const routine = await query(
      `DELETE FROM automation_history
       WHERE status <> 'error'
         AND fired_at < DATE_SUB(NOW(), INTERVAL 30 DAY)`
    );
    const acked = await query(
      `DELETE FROM automation_history
       WHERE status = 'error' AND acknowledged = 1
         AND fired_at < DATE_SUB(NOW(), INTERVAL 90 DAY)`
    );
    const total = (routine.affectedRows || 0) + (acked.affectedRows || 0);
    if (total > 0) {
      console.log(`[automations] pruned ${routine.affectedRows} routine + ${acked.affectedRows} old-acked`);
    }
    return { ok: true, pruned: total };
  }

  if (kind === "audit-cleanup") {
    // Two-tier retention. Routine entries (sign-in success, allowlist
    // rejections, etc.) are pruned at 48 h. Major admin actions —
    // role changes, user deletes, bulk wipes — are flagged is_major=1
    // and kept for 7 days so an audit reviewer has a full week to spot
    // unauthorized escalation.
    const minor = await query(
      `DELETE FROM audit_log
       WHERE (is_major = 0 OR is_major IS NULL)
         AND created_at < DATE_SUB(NOW(), INTERVAL 48 HOUR)`
    );
    const major = await query(
      `DELETE FROM audit_log
       WHERE is_major = 1
         AND created_at < DATE_SUB(NOW(), INTERVAL 7 DAY)`
    );
    const total = (minor.affectedRows || 0) + (major.affectedRows || 0);
    if (total > 0) {
      console.log(`[audit] pruned ${minor.affectedRows} routine + ${major.affectedRows} major`);
    }

    // One-time email sign-in tokens: prune rows past expiry + 24h so a
    // used-but-recent link is still visible in the audit trail for a
    // day. Runs on the same hourly cadence as the audit-log sweep to
    // keep the retention curve tight.
    try {
      const otl = await query(
        `DELETE FROM email_signin_tokens
         WHERE expires_at < DATE_SUB(NOW(), INTERVAL 24 HOUR)`
      );
      if (otl.affectedRows) console.log(`[signin_link] pruned ${otl.affectedRows} expired tokens`);
    } catch (e) {
      // Table may not exist on a not-yet-migrated deploy.
      console.warn(`[signin_link] cleanup skipped: ${e.message}`);
    }
    try {
      const handoffs = await query(
        `DELETE FROM signin_handoff_codes
         WHERE expires_at < DATE_SUB(NOW(), INTERVAL 24 HOUR)`
      );
      if (handoffs.affectedRows) console.log(`[signin_link] pruned ${handoffs.affectedRows} expired handoff codes`);
    } catch (e) {
      console.warn(`[signin_link] handoff cleanup skipped: ${e.message}`);
    }

    return { ok: true, pruned: total };
  }

  const item = await queryOne("SELECT * FROM plaid_items WHERE id = ?", [itemId]);
  if (!item) throw new Error("Item not found");
  const token = decrypt(item.access_token_enc);

  // Wrap individual-item syncs with the same logging the periodic branch
  // does, so manual Sync-button presses and webhook-driven syncs also
  // surface pending/posted counts.
  const logResult = (r) => {
    const t = r?.transactions || (kind === "transactions" ? r : null);
    if (!t) return;
    console.log(
      `[sync] item=${itemId} (${item.institution_name || "?"}) kind=${kind} ` +
      `added=${t.added ?? 0} (posted=${t.posted ?? 0}, pending=${t.pending ?? 0}) ` +
      `modified=${t.modified ?? 0} removed=${t.removed ?? 0}`
    );
  };

  if (kind === "transactions") {
    const r = await syncTransactions(userId, itemId, token);
    logResult(r);
    return r;
  }
  if (kind === "holdings") return syncHoldings(userId, itemId, token);
  const r = await fullSyncItem(userId, itemId);
  logResult(r);
  return r;
}, { connection, concurrency: 4 });

new Worker("mail", async (job) => sendMail(job.data), { connection, concurrency: 2 });

console.log("Worker started.");
schedulePeriodic().catch(err => console.error("schedule error:", err));

process.on("SIGTERM", async () => { await pool.end(); process.exit(0); });