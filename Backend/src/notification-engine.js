// SPDX-License-Identifier: AGPL-3.0-or-later
import { query, queryOne } from "./db.js";
import { enqueueMail } from "./queue.js";
import { renderNotificationDigest } from "./mailer.js";
import { getMasterPeriod, spentForBudgetInWindow } from "./budget-utils.js";
import { sendPush, shouldPushNow, pickTopPush } from "./push.js";

// Which notification types have ALREADY fired a lock-screen push
// for this user today? Used by both the cron fanout and the inline
// event hook to suppress repeats of the same type in the same day —
// the row still gets inserted (bell shows every alert) but the OS
// banner only appears once per type per day.
async function typesPushedToday(userId) {
  const rows = await query(
    `SELECT DISTINCT type FROM notifications
     WHERE user_id = ? AND pushed_at IS NOT NULL
       AND DATE(pushed_at) = CURDATE()`,
    [userId]
  );
  return new Set(rows.map(r => r.type));
}
async function stampPushed(notificationId) {
  try {
    await query("UPDATE notifications SET pushed_at = NOW() WHERE id = ?", [notificationId]);
  } catch { /* best-effort — a missed stamp only means one extra push tomorrow */ }
}

async function insertNotification(userId, n) {
  const dupe = await queryOne(
    `SELECT id FROM notifications WHERE user_id = ? AND type = ? AND title = ?
     AND DATE(created_at) = CURDATE()`,
    [userId, n.type, n.title]
  );
  if (dupe) return null;
  const r = await query(
    `INSERT INTO notifications (user_id, type, icon, color, title, body) VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, n.type, n.icon || null, n.color || null, n.title, n.body || null]
  );
  return { id: r.insertId, ...n };
}

export async function generateNotifications(userId) {
  const created = [];

  // Per-user notification prefs. Every threshold + toggle defaults to the
  // legacy hardcoded value when null so an unmigrated user row still
  // produces sensible alerts.
  const prefs = await queryOne(
    `SELECT notify_large_txn, large_txn_threshold,
            notify_income, income_threshold,
            notify_budget_warning, budget_warning_pct,
            notify_budget_exceeded, notify_goal_milestone,
            notify_bill_reminders, notify_bill_days_before,
            notify_cashflow_enabled, notify_cashflow_min,
            notify_budget_usage_enabled, notify_budget_usage_pct,
            notification_email, email_frequency, email_weekday,
            push_frequency, include_credit_in_budgets
     FROM users WHERE id = ?`,
    [userId]
  ) || {};
  const largeTxnOn   = prefs.notify_large_txn !== 0 && prefs.notify_large_txn !== false;
  const largeTxnAmt  = Math.max(1, Number(prefs.large_txn_threshold) || 500);
  const incomeOn     = prefs.notify_income !== 0 && prefs.notify_income !== false;
  const incomeAmt    = Math.max(1, Number(prefs.income_threshold) || 100);
  const budgetWarnOn = prefs.notify_budget_warning !== 0 && prefs.notify_budget_warning !== false;
  const budgetWarnPct = Math.min(99, Math.max(1, Number(prefs.budget_warning_pct) || 80)) / 100;
  const budgetOverOn = prefs.notify_budget_exceeded !== 0 && prefs.notify_budget_exceeded !== false;
  const goalMileOn   = prefs.notify_goal_milestone !== 0 && prefs.notify_goal_milestone !== false;
  const billRemOn    = prefs.notify_bill_reminders !== 0 && prefs.notify_bill_reminders !== false;
  const billDays     = Math.max(0, Math.min(60, Number(prefs.notify_bill_days_before) || 3));
  const cashflowOn   = prefs.notify_cashflow_enabled === 1 || prefs.notify_cashflow_enabled === true;
  const cashflowMin  = Number(prefs.notify_cashflow_min) || 0;
  const budgetUsageOn  = prefs.notify_budget_usage_enabled === 1 || prefs.notify_budget_usage_enabled === true;
  const budgetUsagePct = Math.min(200, Math.max(1, Number(prefs.notify_budget_usage_pct) || 90));

  // ── Budget overspend / approaching limit ────────────────────────
  const master = await getMasterPeriod(userId);
  const budgets = await query(
    `SELECT b.id, b.category, b.amount,
            b.account_id, a.name AS accountName
     FROM budgets b
     LEFT JOIN accounts a ON a.id = b.account_id
     WHERE b.user_id = ?`,
    [userId]
  );
  for (const b of budgets) {
    const spent = await spentForBudgetInWindow(userId, b, master.startStr, master.endStr);
    const pct = spent / Number(b.amount);
    const displayName = b.account_id ? (b.accountName || "Credit Card") : b.category;
    if (pct >= 1 && budgetOverOn) {
      const n = await insertNotification(userId, {
        type: "budget_exceeded", icon: "AlertTriangle", color: "red",
        title: `Budget exceeded: ${displayName}`,
        body: `You've spent $${spent.toFixed(2)} of your $${Number(b.amount).toFixed(2)} budget this period.`,
      });
      if (n) created.push(n);
    } else if (pct >= budgetWarnPct && budgetWarnOn) {
      const n = await insertNotification(userId, {
        type: "budget_warning", icon: "AlertCircle", color: "amber",
        title: `Approaching limit: ${displayName}`,
        body: `${Math.round(pct * 100)}% of your $${Number(b.amount).toFixed(2)} budget used this period.`,
      });
      if (n) created.push(n);
    }
  }

  // ── Large transaction alert (last 24h) ───────────────────────────
  if (largeTxnOn) {
    const big = await query(
      `SELECT merchant, amount, date FROM transactions
       WHERE user_id = ? AND amount < -?
         AND date >= DATE_SUB(CURDATE(), INTERVAL 1 DAY)
         AND (is_transfer = 0 OR is_transfer IS NULL)
         AND (is_scheduled = 0 OR is_scheduled IS NULL)
         AND voided_at IS NULL`,
      [userId, largeTxnAmt]
    );
    for (const t of big) {
      const n = await insertNotification(userId, {
        type: "large_transaction", icon: "TrendingDown", color: "amber",
        title: `Large transaction: ${t.merchant}`,
        body: `$${Math.abs(Number(t.amount)).toFixed(2)} on ${t.date}`,
      });
      if (n) created.push(n);
    }
  }

  // ── Income received (last 24h) ──────────────────────────────────
  // Positive transactions on non-credit accounts only — credit-card refunds
  // and card-payments aren't paychecks, so they get the same exclusion the
  // income tracker uses.
  if (incomeOn) {
    const income = await query(
      `SELECT t.merchant, t.amount, t.date
       FROM transactions t
       LEFT JOIN accounts a ON a.id = t.account_id
       WHERE t.user_id = ? AND t.amount > ?
         AND (a.type IS NULL OR a.type <> 'credit')
         AND (t.is_transfer = 0 OR t.is_transfer IS NULL)
         AND (t.is_scheduled = 0 OR t.is_scheduled IS NULL)
         AND t.voided_at IS NULL
         AND t.date >= DATE_SUB(CURDATE(), INTERVAL 1 DAY)`,
      [userId, incomeAmt]
    );
    for (const t of income) {
      const merchant = (t.merchant || "").trim() || "your account";
      const n = await insertNotification(userId, {
        type: "income_received", icon: "TrendingUp", color: "emerald",
        title: `Congrats You Got Paid! · ${merchant}`,
        body: `$${Number(t.amount).toFixed(2)} on ${t.date}`,
      });
      if (n) created.push(n);
    }
  }

  // ── Goal progress ────────────────────────────────────────────────
  const goals = await query("SELECT * FROM goals WHERE user_id = ?", [userId]);
  for (const g of goals) {
    const pct = Number(g.saved) / Number(g.target);
    if (pct >= 1 && goalMileOn) {
      const n = await insertNotification(userId, {
        type: "goal_complete", icon: "Trophy", color: "emerald",
        title: `Goal reached: ${g.name}!`,
        body: `You hit your $${Number(g.target).toFixed(2)} target.`,
      });
      if (n) created.push(n);
    } else if (pct >= 0.75 && goalMileOn) {
      const n = await insertNotification(userId, {
        type: "goal_milestone", icon: "Target", color: "blue",
        title: `${Math.round(pct * 100)}% to ${g.name}`,
        body: `$${Number(g.saved).toFixed(2)} of $${Number(g.target).toFixed(2)} saved.`,
      });
      if (n) created.push(n);
    }
  }

  // ── Bill reminders (Stage B: X days before due) ──────────────────
  //   Fires once per open bill cycle whose due_date is within N days
  //   from today. Dedup by (type, title) so a 3-day reminder for the
  //   same cycle only fires once even if the engine runs multiple
  //   times a day.
  if (billRemOn) {
    const dueSoon = await query(
      `SELECT bc.id, bc.due_date, bc.expected_amount,
              b.name AS bill_name,
              DATEDIFF(bc.due_date, CURDATE()) AS days_out
       FROM bill_cycles bc
       JOIN bills b ON b.id = bc.bill_id AND b.archived_at IS NULL
       WHERE bc.user_id = ?
         AND bc.paid_at IS NULL AND bc.skipped = 0
         AND bc.due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL ? DAY)
       ORDER BY bc.due_date ASC`,
      [userId, billDays]
    );
    for (const c of dueSoon) {
      const when = Number(c.days_out) === 0 ? "today"
        : Number(c.days_out) === 1 ? "tomorrow"
        : `in ${c.days_out} days`;
      const n = await insertNotification(userId, {
        type: "bill_reminder", icon: "Calendar", color: "amber",
        title: `${c.bill_name} due ${when}`,
        body: `Expected $${Number(c.expected_amount).toFixed(2)} · due ${c.due_date}`,
      });
      if (n) created.push(n);
    }
  }

  // ── Cashflow threshold alert (Stage B) ───────────────────────────
  //   Projects forward: sums historical daily deltas + scheduled txns
  //   + open bill cycles over the next 30 days and checks whether the
  //   running non-credit account balance ever dips below the user's
  //   minimum. Fires at most once per day per user.
  if (cashflowOn) {
    const balRow = await queryOne(
      `SELECT COALESCE(SUM(balance), 0) AS bal
       FROM accounts
       WHERE user_id = ? AND (type IS NULL OR type NOT IN ('credit', 'loan'))`,
      [userId]
    );
    let running = Number(balRow?.bal || 0);
    let lowest = running;
    let lowestDay = null;
    // Scheduled outflows from transactions marked is_scheduled.
    const scheduled = await query(
      `SELECT date, SUM(amount) AS delta FROM transactions
       WHERE user_id = ? AND is_scheduled = 1
         AND date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 30 DAY)
         AND voided_at IS NULL
       GROUP BY date ORDER BY date ASC`,
      [userId]
    );
    // Open bill cycles due in window (assume expected_amount will leave
    // the account by due_date if still unpaid).
    const bills = await query(
      `SELECT bc.due_date AS date, -SUM(bc.expected_amount) AS delta
       FROM bill_cycles bc
       JOIN bills b ON b.id = bc.bill_id AND b.archived_at IS NULL
       WHERE bc.user_id = ? AND bc.paid_at IS NULL AND bc.skipped = 0
         AND bc.due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 30 DAY)
       GROUP BY bc.due_date ORDER BY bc.due_date ASC`,
      [userId]
    );
    const perDay = new Map();
    for (const r of scheduled) perDay.set(String(r.date), (perDay.get(String(r.date)) || 0) + Number(r.delta));
    for (const r of bills)     perDay.set(String(r.date), (perDay.get(String(r.date)) || 0) + Number(r.delta));
    const dates = [...perDay.keys()].sort();
    for (const d of dates) {
      running += perDay.get(d);
      if (running < lowest) { lowest = running; lowestDay = d; }
    }
    if (lowest < cashflowMin) {
      const n = await insertNotification(userId, {
        type: "cashflow_low", icon: "TrendingDown", color: "rose",
        title: `Cash flow projected to dip below $${cashflowMin}`,
        body: `Low point of $${lowest.toFixed(2)}${lowestDay ? ` on ${lowestDay}` : ""} in the next 30 days.`,
      });
      if (n) created.push(n);
    }
  }

  // ── Overall budget usage alert (D9) ─────────────────────────────
  // Same math as the "Budget usage" bar in the Budgets tab:
  //   spent  = SUM(ABS(txn amount)) across every non-credit expense
  //            whose category matches a non-card budget this period.
  //   basis  = expected income for the period when > 0, else current
  //            income. Alert fires when spent/basis >= threshold%.
  //
  // Dedup lives at title-level via insertNotification (once per day per
  // exact title) plus we bake the current master-period start into the
  // title so a fresh period gets a fresh notification chance without
  // re-firing every day within the same period.
  if (budgetUsageOn) {
    // Respect the user's include_credit_in_budgets toggle — the alert
    // math has to match what the Budgets tab shows, or the user gets
    // a "budget usage 90%" alert while their in-app usage bar reads
    // 60% (or vice versa).
    const includeCreditNotif = !!prefs.include_credit_in_budgets;
    const creditFilterNotif = includeCreditNotif
      ? "" : "AND (a.type IS NULL OR a.type <> 'credit')";
    const spentRow = await queryOne(
      `SELECT COALESCE(SUM(ABS(t.amount)), 0) AS total
       FROM transactions t
       JOIN budgets b ON b.user_id = t.user_id AND b.category = t.category
                     AND b.account_id IS NULL
       LEFT JOIN accounts a ON a.id = t.account_id
       WHERE t.user_id = ? AND t.amount < 0
         AND t.date >= ? AND t.date < ?
         ${creditFilterNotif}
         AND (t.is_transfer = 0 OR t.is_transfer IS NULL)
         AND (t.is_scheduled = 0 OR t.is_scheduled IS NULL)
         AND t.voided_at IS NULL`,
      [userId, master.startStr, master.endStr]
    );
    const spent = Number(spentRow?.total || 0);
    const incRow = await queryOne(
      `SELECT COALESCE(SUM(t.amount), 0) AS total
       FROM transactions t
       LEFT JOIN accounts a ON a.id = t.account_id
       WHERE t.user_id = ? AND t.amount > 0
         AND t.date >= ? AND t.date < ?
         AND (a.type IS NULL OR a.type <> 'credit')
         AND (t.is_transfer = 0 OR t.is_transfer IS NULL)
         AND (t.is_scheduled = 0 OR t.is_scheduled IS NULL)
         AND t.voided_at IS NULL
         AND (t.exclude_from_budget_income = 0 OR t.exclude_from_budget_income IS NULL)`,
      [userId, master.startStr, master.endStr]
    );
    const income = Number(incRow?.total || 0);
    const expRow = await queryOne(
      `SELECT COALESCE(SUM(t.amount), 0) AS total
       FROM transactions t
       LEFT JOIN accounts a ON a.id = t.account_id
       WHERE t.user_id = ? AND t.amount > 0
         AND t.date >= ? AND t.date < ?
         AND t.budget_expected_income = 1
         AND (a.type IS NULL OR a.type <> 'credit')
         AND (t.is_transfer = 0 OR t.is_transfer IS NULL)
         AND t.voided_at IS NULL
         AND (t.exclude_from_budget_income = 0 OR t.exclude_from_budget_income IS NULL)`,
      [userId, master.startStr, master.endStr]
    );
    const expected = Number(expRow?.total || 0);
    const basis = expected > 0 ? expected : income;
    if (basis > 0) {
      const pctUsed = Math.round((spent / basis) * 100);
      if (pctUsed >= budgetUsagePct) {
        const n = await insertNotification(userId, {
          type: "budget_usage_high",
          icon: "AlertTriangle",
          color: "rose",
          // Bake the period start into the title so the once-per-day dedup
          // (which keys on title) doesn't block a fresh notification when
          // a new master period starts.
          title: `Budget usage at ${pctUsed}% of ${expected > 0 ? "expected" : "current"} income (${master.startStr})`,
          body: `You've spent $${spent.toFixed(2)} of your $${basis.toFixed(2)} basis this period. Threshold was ${budgetUsagePct}%.`,
        });
        if (n) created.push(n);
      }
    }
  }

  // ── Email digest ─────────────────────────────────────────────────
  // email_frequency: "instant" / "daily" (default) / "weekly".
  //   instant → send whenever there are new notifications this run.
  //   daily   → same as instant (engine runs once daily). Different verbiage
  //             in the UI to set expectations.
  //   weekly  → only send when today's weekday matches user.email_weekday
  //             (0=Sun … 6=Sat, default Mon).
  if (created.length > 0 && prefs.notification_email) {
    const freq = (prefs.email_frequency || "daily").toLowerCase();
    let shouldSend = freq !== "weekly";
    if (freq === "weekly") {
      const todayDow = new Date().getDay();
      shouldSend = todayDow === ((Number(prefs.email_weekday) || 1) % 7);
    }
    if (shouldSend) {
      const u = await queryOne(`SELECT email, name FROM users WHERE id = ?`, [userId]);
      if (u) {
        const mail = renderNotificationDigest({ userName: u.name, notifications: created });
        await enqueueMail({ to: u.email, ...mail });
      }
    }
  }

  // ── Web Push fanout ──────────────────────────────────────────────
  // Push is always instant (see shouldPushNow). When the cron sweep
  // produces multiple notifications at once (typical when the user
  // has a bunch of budget breaches + a bill reminder + a large
  // transaction all detected in the same run), we collapse to ONE
  // push whose content is the highest-priority alert. The bell still
  // shows every row inserted above; only the OS-level banner is
  // deduplicated so the lock screen isn't a wall of Coinvane pings.
  // Inline pushes (from sync.js right after a Plaid arrival) are a
  // separate pathway — see maybePushForInlineEvent below.
  if (created.length > 0 && prefs.notification_push) {
    // Drop any notification whose TYPE has already been pushed today
    // (could be from an earlier cron run this same day, or from an
    // inline event fired during Plaid sync). Prevents 3 same-type
    // pings from three same-day cron windows.
    const alreadyPushed = await typesPushedToday(userId);
    const candidates = created.filter(n => !alreadyPushed.has(n.type));
    const top = pickTopPush(candidates);
    if (top) {
      const suffix = candidates.length > 1 ? ` (+${candidates.length - 1} more)` : "";
      try {
        await sendPush(userId, {
          title: top.title + suffix,
          body:  top.body || "",
          tag:   top.type,
          url:   "/",
        });
        await stampPushed(top.id);
      } catch (e) {
        console.warn(`[push] fanout failed for user ${userId}:`, e.message);
      }
    }
  }
  return created;
}

/**
 * Daily cron step — called from worker.js alongside generateNotifications.
 * Finds marked-present rows older than the user's chosen threshold
 * (notify_marked_present_stale_days ∈ {15, 30, 60, 90}) that Plaid has
 * NOT yet adopted, and fires one in-app + push notification per row.
 * `stale_notified_at` is stamped on each row so we never nag twice for
 * the same row — if Plaid eventually adopts, that stamp gets cleared
 * in tryAdoptManual; if the user un-marks, PATCH /:id/scheduled clears
 * it; if they delete, the row goes with it.
 *
 * Priority 95 in pickTopPush (just below large_transaction=100). The
 * daily cron runs the fanout; this step's push respects the same
 * per-type per-day dedup via typesPushedToday + stampPushed.
 */
export async function notifyStaleMarkedPresent(userId) {
  const prefs = await queryOne(
    `SELECT notify_marked_present_stale AS enabled,
            notify_marked_present_stale_days AS days,
            notification_push
     FROM users WHERE id = ?`,
    [userId]
  );
  if (!prefs || !prefs.enabled) return [];
  // Guard the days value to the allowed set — a bad value falls back
  // to 60 rather than silently skipping or spamming.
  const days = [15, 30, 60, 90].includes(Number(prefs.days))
    ? Number(prefs.days)
    : 60;
  const stale = await query(
    `SELECT t.id, t.date, t.merchant, t.amount,
            t.manually_marked_present_at
     FROM transactions t
     WHERE t.user_id = ?
       AND t.manually_marked_present_at IS NOT NULL
       AND t.manually_marked_present_at < DATE_SUB(NOW(), INTERVAL ? DAY)
       AND t.plaid_transaction_id IS NULL
       AND (t.is_scheduled = 0 OR t.is_scheduled IS NULL)
       AND t.voided_at IS NULL
       AND t.stale_notified_at IS NULL
     ORDER BY t.manually_marked_present_at ASC`,
    [userId, days]
  );
  const created = [];
  for (const row of stale) {
    const amountStr = `$${Number(row.amount).toFixed(2)}`;
    const dateStr = row.date instanceof Date
      ? row.date.toISOString().slice(0, 10)
      : String(row.date).slice(0, 10);
    const n = await insertNotification(userId, {
      type: "marked_present_stale",
      icon: "AlertCircle", color: "amber",
      title: `Credit of ${amountStr} for ${row.merchant} still pending`,
      body: `Credit of ${amountStr} for ${row.merchant} from ${dateStr} still pending Plaid confirmation after ${days} days. Delete the row or un-mark it if Plaid isn't delivering.`,
    });
    if (n) {
      // Stamp the row so we don't notify again tomorrow. Dedup within
      // insertNotification is same-day only — stale_notified_at is the
      // lifetime guard.
      try {
        await query(
          "UPDATE transactions SET stale_notified_at = NOW() WHERE id = ? AND user_id = ?",
          [row.id, userId]
        );
      } catch { /* best-effort — a missed stamp means one extra tomorrow */ }
      created.push(n);
    }
  }
  // Push fanout — same per-type per-day dedup pattern as
  // generateNotifications. Only fires when the user has push enabled.
  if (created.length > 0 && prefs.notification_push) {
    const pushedTypes = await typesPushedToday(userId);
    if (!pushedTypes.has("marked_present_stale")) {
      const winner = pickTopPush(created);
      if (winner) {
        try {
          const ok = await sendPush(userId, {
            title: winner.title,
            body: winner.body,
            url: "/transactions",
          });
          if (ok) await stampPushed(winner.id);
        } catch { /* silent */ }
      }
    }
  }
  return created;
}

/**
 * Inline notification hook — called from sync.js right after a Plaid
 * transaction is inserted. Checks whether this ONE transaction should
 * trigger an immediate large-txn or income alert per the user's prefs.
 * If it does, creates the notification row AND pushes it if the user's
 * push_frequency is "instant". "daily" / "weekly" users don't get
 * pushed here — the 8AM cron will pick the row up and push under its
 * cadence rules.
 *
 * Silent-fail: sync must never block on notification/push machinery.
 */
export async function maybePushForInlineEvent(userId, txn) {
  try {
    const prefs = await queryOne(
      `SELECT notify_large_txn, large_txn_threshold,
              notify_income, income_threshold,
              notification_push, push_frequency, email_weekday
       FROM users WHERE id = ?`,
      [userId]
    );
    if (!prefs) return;
    const amount = Number(txn.amount);
    if (!(amount)) return;

    let n = null;
    // Large outflow — matches the daily check's criteria (< -threshold,
    // non-transfer, non-scheduled, non-voided). Sync only calls us for
    // freshly-inserted rows so we don't need those filters here.
    if (
      amount < 0
      && (prefs.notify_large_txn !== 0 && prefs.notify_large_txn !== false)
      && Math.abs(amount) >= Math.max(1, Number(prefs.large_txn_threshold) || 500)
    ) {
      n = await insertNotification(userId, {
        type: "large_transaction", icon: "TrendingDown", color: "amber",
        title: `Large transaction: ${txn.merchant || "unknown"}`,
        body: `$${Math.abs(amount).toFixed(2)} on ${txn.date || "today"}`,
      });
    } else if (
      amount > 0
      && (prefs.notify_income !== 0 && prefs.notify_income !== false)
      && amount >= Math.max(1, Number(prefs.income_threshold) || 100)
    ) {
      n = await insertNotification(userId, {
        type: "income_received", icon: "TrendingUp", color: "emerald",
        title: `Congrats You Got Paid! · ${(txn.merchant || "your account").trim()}`,
        body: `$${amount.toFixed(2)} on ${txn.date || "today"}`,
      });
    }
    if (!n) return;

    // Push is always instant for inline events. The notification row
    // already exists in the bell either way, so a push-off user simply
    // sees the bell dot. Skip the OS push if we've already pinged
    // this same type today (from an earlier inline event or a cron
    // sweep) — the bell still surfaces every alert.
    if (prefs.notification_push) {
      const alreadyPushed = await typesPushedToday(userId);
      if (!alreadyPushed.has(n.type)) {
        try {
          await sendPush(userId, {
            title: n.title, body: n.body || "",
            tag: n.type, url: "/",
          });
          await stampPushed(n.id);
        } catch { /* silent — daily cron catches stragglers */ }
      }
    }
  } catch (e) {
    console.warn(`[notify] inline event failed for user ${userId}:`, e.message);
  }
}
