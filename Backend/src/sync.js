// SPDX-License-Identifier: AGPL-3.0-or-later
import { plaid } from "./plaid-client.js";
import { query, queryOne } from "./db.js";
import { decrypt } from "./crypto.js";
import { runRulesForTrigger } from "./automation-engine.js";
import { tryMatchTransactionToBill } from "./bill-utils.js";
import { maybePushForInlineEvent } from "./notification-engine.js";
import crypto from "node:crypto";

const PLAID_TO_INTERNAL_TYPE = {
  depository: "cash", credit: "credit", loan: "loan",
  investment: "investment", other: "other",
};

const CATEGORY_MAP = {
  FOOD_AND_DRINK: "Restaurants", GROCERIES: "Groceries",
  GENERAL_MERCHANDISE: "Shopping", TRANSPORTATION: "Gas & Fuel",
  TRAVEL: "Travel", ENTERTAINMENT: "Entertainment",
  RENT_AND_UTILITIES: "Utilities", LOAN_PAYMENTS: "Other",
  MEDICAL: "Health & Fitness", PERSONAL_CARE: "Health & Fitness",
  INCOME: "Income", TRANSFER_IN: "Transfer", TRANSFER_OUT: "Transfer",
};

// Plaid PFC codes that mean brokerage dividend, savings-interest, or
// bond coupon income. All roll into "Interest & Dividends" — a Schedule
// B category ready for a CPA to pull from at year end.
const DIVIDEND_INTEREST_CODES = new Set([
  "INCOME_DIVIDENDS", "INCOME_INTEREST_EARNED",
  "TRANSFER_IN_INVESTMENT_AND_RETIREMENT_INVESTMENT_INCOME",
]);
const DIVIDEND_INTEREST_MERCHANT_PATTERNS = [
  /\bdividend\b/i, /\bdiv\s+re[iv]/i, /\binterest earned\b/i,
  /\bintrst\b/i, /\bcoupon\b/i,
];

function normalizeCategory(c, merchant) {
  if (DIVIDEND_INTEREST_CODES.has(c)) return "Interest & Dividends";
  if (merchant && DIVIDEND_INTEREST_MERCHANT_PATTERNS.some(re => re.test(merchant))) {
    return "Interest & Dividends";
  }
  return CATEGORY_MAP[c] || "Other";
}

export async function syncAccounts(userId, itemId, accessToken, institutionName) {
  const resp = await plaid.accountsGet({ access_token: accessToken });
  for (const a of resp.data.accounts) {
    const internalType = PLAID_TO_INTERNAL_TYPE[a.type] || "other";
    const balance = a.type === "credit" || a.type === "loan"
      ? -Math.abs(a.balances.current || 0)
      : (a.balances.current || 0);
    await query(
      `INSERT INTO accounts (user_id, plaid_item_id, plaid_account_id, name, type, subtype,
                              balance, limit_amount, institution, last_sync_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE name = VALUES(name), balance = VALUES(balance),
                                limit_amount = VALUES(limit_amount), last_sync_at = NOW()`,
      [userId, itemId, a.account_id, a.name, internalType, a.subtype || null,
       balance, a.balances.limit || null, institutionName || null]
    );
  }
  // ── Re-apply pending marked-present adjustments ────────────────────
  // accountsGet above overwrites the balance with Plaid's number. Any
  // credit the user applied via Mark Present on a Plaid-linked row
  // would be wiped. Re-sum un-adopted marked-present deltas per
  // account and re-apply, so the credit stays visible until Plaid
  // actually delivers the matching real transaction (which
  // tryAdoptManual below will match and stamp the row's
  // plaid_transaction_id — the filter below excludes those so they
  // don't double-credit after adoption).
  await reapplyMarkedPresentDeltas(userId, itemId);
}

// Called from syncAccounts above. Groups un-adopted marked-present
// rows by account_id, sums their amounts, and credits each account.
// Loan accounts flip sign per the mirrored logic in
// adjustAccountBalanceAllowPlaid (routes/transactions.js).
//
// A row counts as "pending" when:
//   is_scheduled = 0                 (user already marked present)
//   plaid_transaction_id IS NULL     (Plaid hasn't adopted it yet)
//   manually_marked_present_at NN    (actual mark-present origin, not
//                                     a one-off manual row)
async function reapplyMarkedPresentDeltas(userId, itemId) {
  const pending = await query(
    `SELECT t.account_id,
            SUM(t.amount) AS pending_sum
     FROM transactions t
     JOIN accounts a ON a.id = t.account_id
     WHERE t.user_id = ?
       AND a.plaid_item_id = ?
       AND t.is_scheduled = 0
       AND t.plaid_transaction_id IS NULL
       AND t.manually_marked_present_at IS NOT NULL
       AND t.voided_at IS NULL
     GROUP BY t.account_id`,
    [userId, itemId]
  );
  for (const row of pending) {
    const acc = await queryOne(
      "SELECT type FROM accounts WHERE id = ?", [row.account_id]
    );
    if (!acc) continue;
    const applied = acc.type === "loan"
      ? -Number(row.pending_sum)
      : Number(row.pending_sum);
    await query(
      "UPDATE accounts SET balance = balance + ? WHERE id = ?",
      [applied, row.account_id]
    );
  }
}

export async function syncTransactions(userId, itemId, accessToken) {
  const item = await queryOne("SELECT sync_cursor FROM plaid_items WHERE id = ?", [itemId]);
  let cursor = item?.sync_cursor || null;
  let added = [], modified = [], removed = [], hasMore = true;

  while (hasMore) {
    const resp = await plaid.transactionsSync({
      access_token: accessToken,
      cursor: cursor || undefined,
    });
    added = added.concat(resp.data.added);
    modified = modified.concat(resp.data.modified);
    removed = removed.concat(resp.data.removed);
    hasMore = resp.data.has_more;
    cursor = resp.data.next_cursor;
  }

  const accountMap = new Map(
    (await query(
      "SELECT id, plaid_account_id FROM accounts WHERE user_id = ? AND plaid_item_id = ?",
      [userId, itemId]
    )).map(a => [a.plaid_account_id, a.id])
  );

  // Load this user's merchant → { category, forced_type } rules so their
  // preferences win over Plaid's classifier. forced_type lets the user
  // override a Plaid mis-classification (e.g. an ATM cashback that Plaid
  // keeps flagging as TRANSFER_OUT) once and have every future sync
  // agree. (Per-user; never reads/writes another user's rules.)
  //
  // We store BOTH an exact-match Map (hot path) AND a sorted list of
  // (key, rule) pairs for substring fallback. Why: Plaid returns varying
  // merchant strings for the same vendor — a rule saved as "venmo" has
  // to match a future "venmo *john doe payment", "venmo *xyz", etc.
  // Without this, the user's reclassify looks like it only worked on
  // the specific past row they opened. Longest-substring-wins so a more
  // specific rule ("venmo *groceries") beats a general one ("venmo")
  // when both match. Sorted longest-first for deterministic order.
  const ruleRows = await query(
    "SELECT merchant, category, forced_type FROM merchant_rules WHERE user_id = ?",
    [userId]
  );
  const ruleMap = new Map(
    ruleRows.map(r => [r.merchant.toLowerCase(), { category: r.category, forced: r.forced_type || null }])
  );
  const ruleListByLength = ruleRows
    .map(r => ({ key: r.merchant.toLowerCase(), rule: { category: r.category, forced: r.forced_type || null } }))
    .sort((a, b) => b.key.length - a.key.length);
  const findMerchantRule = (incomingMerchantLc) => {
    // Exact first (common path when Plaid's merchant_name is clean).
    const exact = ruleMap.get(incomingMerchantLc);
    if (exact) return exact;
    // Substring fallback: longest rule key that appears inside the
    // incoming merchant string. Requires a minimum of 3 chars so a
    // 1-2 char rule can't accidentally match everything.
    for (const entry of ruleListByLength) {
      if (entry.key.length < 3) continue;
      if (incomingMerchantLc.includes(entry.key)) return entry.rule;
    }
    return undefined;
  };

  // Track pending vs posted counts for diagnostics. The toast / worker
  // log shows these so the user can verify pending transactions are
  // actually arriving from their bank. Some banks (smaller credit unions
  // especially) only push transactions to Plaid AFTER they post — if you
  // ever see `pending: 0` after a recent swipe, that's a bank-side delay,
  // not a sync bug.
  let pendingAdded = 0, postedAdded = 0;

  let scheduledAdopted = 0;
  // Plaid transaction_ids for rows that ARE truly new this sync — used
  // after pairing to fire automation triggers only on new arrivals, not
  // on modified/re-synced rows (whose triggers already ran on first
  // landing). Adopted-scheduled rows also fire, since to the user they
  // "arrived" now even if the row id is old.
  const newPlaidIds = new Set(added.map(t => t.transaction_id));
  const adoptedIds = new Set();
  for (const t of [...added, ...modified]) {
    const accId = accountMap.get(t.account_id) || null;
    const merchant = t.merchant_name || t.name || "Unknown";
    const plaidCat = t.personal_finance_category?.primary || (t.category?.[0]) || "Other";
    // User-defined rule takes precedence over Plaid's category. If the
    // user also stamped a forced_type on the rule, that overrides Plaid's
    // transfer classification too (see forced_type handling below).
    // findMerchantRule handles substring matches so a rule saved as
    // "venmo" catches future "VENMO *ABC" / "venmo *xyz" variants.
    const rule = findMerchantRule(merchant.toLowerCase());
    const finalCat = rule?.category || normalizeCategory(plaidCat, merchant);
    // Plaid tagged transfer (strong signal). We flag the row now so the
    // pairing pass below can match it up with the other side even if that
    // side wasn't itself tagged. Overridden by rule.forced when set.
    const plaidIsTransfer =
      plaidCat === "TRANSFER_IN" || plaidCat === "TRANSFER_OUT";
    let finalIsTransfer = plaidIsTransfer ? 1 : 0;
    if (rule?.forced === "transfer")               finalIsTransfer = 1;
    else if (rule?.forced === "income" || rule?.forced === "expense") finalIsTransfer = 0;
    // Plaid returns `amount` positive for outflows and negative for
    // inflows; we store the opposite convention (positive = income).
    // When the user has stamped forced_type=income/expense on this
    // merchant, that override also needs to force the SIGN — otherwise
    // every future Plaid sync will insert with Plaid's original sign
    // and the user's "Mark as Income" rule looks like it didn't save.
    // Fixed amount is used both in the initial INSERT and in the
    // ON DUPLICATE KEY UPDATE path (via VALUES(amount)).
    let finalAmount = -t.amount;
    if (rule?.forced === "income")  finalAmount = Math.abs(finalAmount);
    if (rule?.forced === "expense") finalAmount = -Math.abs(finalAmount);
    if (t.pending) pendingAdded++; else postedAdded++;

    // ── Adopt a scheduled row if the incoming txn matches one ──
    // Same account, sign-matched amount within $5, date within ±3 days.
    // We match on the amount as stored (positive for income, negative for
    // expense) so a scheduled paycheck doesn't accidentally adopt an
    // outgoing bill of similar magnitude. Only rows without a
    // plaid_transaction_id are candidates — never touch an already-adopted
    // (or already-real) row. If a user has multiple candidates we pick
    // the closest by date, then by lowest id (deterministic).
    if (accId) {
      const adoptedId = await tryAdoptScheduled(
        userId, accId, finalAmount, t.date, t.transaction_id,
        merchant, finalCat, t.pending ? 1 : 0, finalIsTransfer
      );
      if (adoptedId) {
        scheduledAdopted++;
        adoptedIds.add(adoptedId);
        // Instant-alert path also fires on adoption — a scheduled
        // paycheck LANDING is exactly when the user wants to know.
        if (!finalIsTransfer) {
          try {
            await maybePushForInlineEvent(userId, {
              amount: finalAmount, merchant, date: t.date,
            });
          } catch { /* silent */ }
        }
        continue;
      }
      // ── Adopt an IMPORTED / manually-entered row if the incoming
      //    Plaid txn matches one. Same-account, exact amount, ±3-day
      //    date window, similar merchant. Prevents dupes when a user
      //    restores a .cvn backup and then reconnects Plaid — Plaid
      //    typically backfills 30-90 days, and every one of those
      //    days is already in the imported data. Without this adopt,
      //    the same swipe would appear twice on the register (once
      //    from the .cvn, once from the fresh Plaid sync).
      const adoptedImportedId = await tryAdoptManual(
        userId, accId, finalAmount, t.date, t.transaction_id,
        merchant, finalCat, t.pending ? 1 : 0, finalIsTransfer
      );
      if (adoptedImportedId) {
        adoptedIds.add(adoptedImportedId);
        // No inline push here — the row was already visible to the
        // user in their imported history; they don't want another
        // "large transaction" alert for something 60 days old.
        continue;
      }
    }

    await query(
      `INSERT INTO transactions (user_id, account_id, plaid_transaction_id, date, merchant,
                                  category, amount, pending, is_transfer)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE date = VALUES(date), merchant = VALUES(merchant),
                                category = VALUES(category), amount = VALUES(amount),
                                pending = VALUES(pending),
                                is_transfer = GREATEST(is_transfer, VALUES(is_transfer))`,
      [userId, accId, t.transaction_id, t.date,
       merchant, finalCat, finalAmount, t.pending ? 1 : 0, finalIsTransfer]
    );
    // The ON DUPLICATE clause uses GREATEST(is_transfer, VALUES) as a
    // hedge against Plaid dropping the transfer flag on modifications
    // (the pairing pass may have already set it). But when the user has
    // an EXPLICIT forced_type of income/expense, that's a stronger signal
    // than any previously-inferred pairing — so squash is_transfer back
    // to 0 after the insert.
    if (rule?.forced === "income" || rule?.forced === "expense") {
      await query(
        `UPDATE transactions
         SET is_transfer = 0, transfer_group_id = NULL
         WHERE user_id = ? AND plaid_transaction_id = ? AND is_transfer = 1`,
        [userId, t.transaction_id]
      );
    }
    // Inline "instant" alerts. Non-transfer rows only — a transfer is
    // just money moving between the user's own accounts, not a "large
    // purchase" or "you got paid." The helper checks the user's prefs
    // (large-txn threshold, income threshold, push_frequency=instant)
    // and no-ops otherwise; the daily cron catches everything else.
    // Only fires for NEWLY-added rows this sync (skip modifications so
    // a Plaid amount tweak doesn't re-alert). insertNotification also
    // has once-per-day-per-title dedup as a second belt.
    if (!finalIsTransfer && newPlaidIds.has(t.transaction_id)) {
      try {
        await maybePushForInlineEvent(userId, {
          amount:   finalAmount,
          merchant,
          date:     t.date,
        });
      } catch { /* silent — sync must not block on notification code */ }
    }
    // If we labelled this row Interest & Dividends, make sure the user
    // has a matching category row with tax_schedule=B so it lands in
    // Schedule B on the tax summary.
    if (finalCat === "Interest & Dividends") {
      await query(
        `INSERT IGNORE INTO categories (user_id, name, color, icon, custom, tax_schedule)
         VALUES (?, 'Interest & Dividends', '#10b981', 'TrendingUp', TRUE, 'B')`,
        [userId]
      );
    }
  }

  for (const r of removed) {
    await query("DELETE FROM transactions WHERE plaid_transaction_id = ? AND user_id = ?",
      [r.transaction_id, userId]);
  }

  // Pair up two-sided transfers across the user's own accounts. Runs after
  // every sync so newly landed rows get grouped in the same pass.
  const pairedCount = await pairInternalTransfers(userId);

  // ── Fire automation triggers for genuinely-new arrivals ─────────
  // Runs AFTER pairInternalTransfers so is_transfer is fully settled
  // before rules see the row. Otherwise a fallback-paired transfer
  // would look like income to a rule that keys on isTransfer.
  //
  // For each row, we fire "transaction_arrived" unconditionally and
  // "income_landed" when amount > 0 (post-transfer-flag). Both use
  // the same context. Modified/re-synced rows are skipped — their
  // triggers ran on first landing.
  const ruleTargets = await pickTriggerTargets(userId, newPlaidIds, adoptedIds);
  for (const row of ruleTargets) {
    const context = {
      transaction: {
        id:           row.id,
        merchant:     row.merchant,
        category:     row.category,
        amount:       Number(row.amount),
        account_id:   row.account_id,
        account_type: row.account_type,
        pending:      !!row.pending,
        is_transfer:  !!row.is_transfer,
        date:         row.date,
      },
    };
    await runRulesForTrigger(userId, "transaction_arrived", context);
    if (Number(row.amount) > 0 && !row.is_transfer) {
      await runRulesForTrigger(userId, "income_landed", context);
    }
    // Bills auto-match: outgoing payments only, silent-fail so a
    // matcher error can't stall the sync loop.
    if (Number(row.amount) < 0 && !row.is_transfer) {
      try { await tryMatchTransactionToBill(userId, context.transaction); }
      catch { /* ignore */ }
    }
  }

  await query("UPDATE plaid_items SET sync_cursor = ?, last_sync_at = NOW() WHERE id = ?",
    [cursor, itemId]);
  return {
    added: added.length,
    modified: modified.length,
    removed: removed.length,
    pending: pendingAdded,
    posted: postedAdded,
    pairedTransfers: pairedCount,
    scheduledAdopted,
  };
}

/**
 * Look for a scheduled row that matches an incoming Plaid transaction and,
 * if found, promote it in place instead of inserting a new row.
 *
 * Rules:
 *   - same user + same account
 *   - is_scheduled = TRUE, plaid_transaction_id IS NULL
 *   - amount matches by sign AND within $5
 *   - date within ±3 days of the incoming date
 *   - closest date-delta wins; lowest id breaks ties
 *
 * Returns the adopted row's id on success, or null if no match.
 */
async function tryAdoptScheduled(
  userId, accountId, signedAmount, incomingDate,
  plaidTxnId, merchant, category, pending, isTransfer
) {
  const AMOUNT_EPS = 5;   // dollars
  const DAY_WINDOW = 3;   // days
  // Same-sign filter to keep a scheduled paycheck from adopting a bill.
  const signClause = signedAmount >= 0 ? "amount >= 0" : "amount < 0";
  const rows = await query(
    `SELECT id, date, amount, category, merchant, note,
            budget_expected_income, recurring_kind, recurring_days
     FROM transactions
     WHERE user_id = ? AND account_id = ?
       AND is_scheduled = 1
       AND plaid_transaction_id IS NULL
       AND ${signClause}
       AND ABS(amount - ?) <= ?
       AND date BETWEEN DATE_SUB(?, INTERVAL ? DAY)
                    AND DATE_ADD(?, INTERVAL ? DAY)
     ORDER BY ABS(DATEDIFF(date, ?)) ASC, id ASC
     LIMIT 1`,
    [userId, accountId, signedAmount, AMOUNT_EPS,
     incomingDate, DAY_WINDOW, incomingDate, DAY_WINDOW, incomingDate]
  );
  const match = rows[0];
  if (!match) return null;

  // Adopt: keep the row's identity, stamp Plaid's data over it, flip the
  // scheduled flag off. plaid_transaction_id becomes the incoming id so
  // future syncs update this row in place via the ON DUPLICATE KEY path.
  await query(
    `UPDATE transactions SET
       plaid_transaction_id = ?,
       date = ?,
       merchant = ?,
       category = ?,
       amount = ?,
       pending = ?,
       is_transfer = GREATEST(is_transfer, ?),
       is_scheduled = 0
     WHERE id = ? AND user_id = ?`,
    [plaidTxnId, incomingDate, merchant, category,
     signedAmount, pending, isTransfer, match.id, userId]
  );

  // Recurring: if this scheduled row was a repeating template (biweekly
  // paycheck, monthly rent, etc.), spawn the next occurrence so cashflow
  // forecast + expected-income budgets stay populated. We anchor on the
  // ORIGINAL scheduled date (match.date), not incomingDate, so drift from
  // slow paychecks doesn't stack up.
  if (match.recurring_kind && match.recurring_kind !== "none") {
    try {
      const nextDate = advanceRecurringDate(match.date, match.recurring_kind, match.recurring_days);
      if (nextDate) {
        // Skip if a next occurrence already exists on that date for this
        // parent chain — happens when the daily cron already spawned it.
        const exists = await query(
          `SELECT id FROM transactions
           WHERE user_id = ? AND recurring_parent_id = ? AND date = ? LIMIT 1`,
          [userId, match.id, nextDate]
        );
        if (!exists.length) {
          await query(
            `INSERT INTO transactions
               (user_id, account_id, date, merchant, category, amount, note,
                is_scheduled, scheduled_at, budget_expected_income,
                recurring_kind, recurring_days, recurring_parent_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, NOW(), ?, ?, ?, ?)`,
            [userId, accountId, nextDate, match.merchant, match.category,
             match.amount, match.note || null,
             match.budget_expected_income || 0,
             match.recurring_kind, match.recurring_days, match.id]
          );
        }
      }
    } catch { /* recurring spawn is best-effort; adoption already committed */ }
  }
  return match.id;
}

/**
 * Adopt-manual: when a Plaid transaction arrives and a MANUAL row
 * (plaid_transaction_id IS NULL, is_scheduled = 0) with the same
 * account + amount + date-vicinity + similar merchant already exists,
 * stamp Plaid's id on the existing row instead of inserting a duplicate.
 *
 * Purpose: user restores a .cvn backup then reconnects Plaid. Plaid
 * backfills 30-90 days; every one of those days is already in the
 * imported data. Without this hook, the same swipe would appear
 * twice on the register — once from .cvn, once from fresh Plaid.
 *
 * Match criteria (tighter than tryAdoptScheduled since imported rows
 * came from Plaid originally and should match ~exactly):
 *   - same user + same account
 *   - is_scheduled = 0, plaid_transaction_id IS NULL
 *   - same sign
 *   - amount within $0.02 (guards against float noise; imported Plaid
 *     data is decimal-exact but a user-typed row for the same purchase
 *     might round)
 *   - date within ±3 days (pending → posted shift, imported "pending"
 *     might have been earlier than the posted date Plaid returns)
 *   - merchant exact case-insensitive OR either contains the other as
 *     a substring (Plaid sometimes returns "WHOLE FOODS MKT #10245"
 *     where the user typed "Whole Foods")
 *   - closest date-delta wins; lowest id breaks ties
 *
 * On adoption we PRESERVE the user's local edits (note, check_number,
 * flag_color, category-if-manual, reconciliation_id, attachment_path,
 * has_attachment, cleared_at, voided_at, split_parent_id, recurring
 * fields) — the row already lived in the user's register; the only
 * thing Plaid teaches us is a) that it's the real thing and b) the
 * pending status. We update plaid_transaction_id + pending; leave
 * everything else alone.
 */
async function tryAdoptManual(
  userId, accountId, signedAmount, incomingDate,
  plaidTxnId, merchant, category, pending, isTransfer
) {
  // Tolerances. Rows that were "Mark Present"-ed by the user
  // (manually_marked_present_at NN) use the looser set:
  //   - amount: max($5, 5% of amount) — handles paycheck variance
  //     (401k %, tax withholding tweaks, bonus weeks)
  //   - date:   ±7 days — handles slow bank reporting, holidays
  // Ordinary manual rows (no mark-present origin) keep the strict
  // $0.02 / ±3 day thresholds so a user-typed one-off doesn't
  // accidentally adopt a lookalike Plaid arrival.
  const STRICT_AMOUNT_EPS = 0.02;
  const STRICT_DAY_WINDOW = 3;
  const LOOSE_FLAT_AMOUNT_EPS = 5;
  const LOOSE_PERCENT_AMOUNT = 0.05;
  const LOOSE_DAY_WINDOW = 7;
  const signClause = signedAmount >= 0 ? "amount >= 0" : "amount < 0";
  const merchantLower = String(merchant || "").toLowerCase();
  // Pull candidates using the widest window — JS side applies the
  // per-row tolerance based on whether the row was marked present.
  const rows = await query(
    `SELECT id, date, merchant, category, amount, manually_marked_present_at
     FROM transactions
     WHERE user_id = ? AND account_id = ?
       AND plaid_transaction_id IS NULL
       AND (is_scheduled = 0 OR is_scheduled IS NULL)
       AND ${signClause}
       AND date BETWEEN DATE_SUB(?, INTERVAL ? DAY)
                    AND DATE_ADD(?, INTERVAL ? DAY)
     ORDER BY ABS(DATEDIFF(date, ?)) ASC, id ASC`,
    [userId, accountId,
     incomingDate, LOOSE_DAY_WINDOW, incomingDate, LOOSE_DAY_WINDOW, incomingDate]
  );
  // Merchant matching in JS — SQL LIKE with two-way substring is awkward
  // to portable-write and the row-count from the amount+date filter is
  // small so this is cheap.
  const match = rows.find(r => {
    const isMarkedPresent = !!r.manually_marked_present_at;
    // Per-row tolerance gate first.
    const amtDelta = Math.abs(Number(r.amount) - signedAmount);
    const amountEps = isMarkedPresent
      ? Math.max(LOOSE_FLAT_AMOUNT_EPS, Math.abs(signedAmount) * LOOSE_PERCENT_AMOUNT)
      : STRICT_AMOUNT_EPS;
    if (amtDelta > amountEps) return false;
    // Date gate — same deal, strict rows get a tighter window post-SQL.
    if (!isMarkedPresent) {
      const rowDateMs = (r.date instanceof Date ? r.date : new Date(r.date)).getTime();
      const incDateMs = new Date(incomingDate).getTime();
      const dayDelta = Math.abs(rowDateMs - incDateMs) / 86400000;
      if (dayDelta > STRICT_DAY_WINDOW) return false;
    }
    // Merchant match: equal, or two-way substring (case-insensitive).
    const rm = String(r.merchant || "").toLowerCase();
    if (!rm && !merchantLower) return true;
    if (!rm || !merchantLower) return false;
    return rm === merchantLower
        || rm.includes(merchantLower)
        || merchantLower.includes(rm);
  });
  if (!match) return null;

  // Adopt: stamp Plaid's id + refresh pending status. Preserve every
  // user-editable field (note, category if the user re-categorized,
  // check_number, flag, cleared_at, reconciliation link, attachment,
  // splits, recurring metadata).
  //
  // manually_marked_present_at STAYS set — the frontend uses
  // (manually_marked_present_at NN) + (plaid_transaction_id NN) to
  // render a GREEN checkmark distinguishing "Mark Present → Plaid
  // confirmed" from "plain Plaid arrival". The sticky sync step
  // excludes rows with plaid_transaction_id anyway, so leaving the
  // stamp doesn't double-credit.
  //
  // stale_notified_at is cleared — the row is no longer stale (Plaid
  // just caught up). If the row DIDN'T previously get a stale notif,
  // this is a no-op write; if it did, clearing it means a future re-
  // mark would get a fresh notification clock, not an immediately-
  // stamped one.
  await query(
    `UPDATE transactions SET
       plaid_transaction_id = ?,
       pending = ?,
       is_transfer = GREATEST(is_transfer, ?),
       stale_notified_at = NULL
     WHERE id = ? AND user_id = ?`,
    [plaidTxnId, pending, isTransfer, match.id, userId]
  );
  return match.id;
}

/**
 * Advance a "YYYY-MM-DD" date by one cadence step. Returns the next date
 * as "YYYY-MM-DD" or null if the cadence is unknown. Uses local date math
 * (no timezone shifts) via UTC-component arithmetic on a UTC-midnight
 * Date, then reformatting the components.
 */
function advanceRecurringDate(dateStr, kind, days) {
  // mysql2 returns DATE columns as JS Date objects by default, so we
  // normalise to a plain "YYYY-MM-DD" string first. Using UTC components
  // avoids the local-timezone off-by-one that hits negative-UTC users.
  let s;
  if (dateStr instanceof Date) {
    s = `${dateStr.getUTCFullYear()}-${String(dateStr.getUTCMonth() + 1).padStart(2, "0")}-${String(dateStr.getUTCDate()).padStart(2, "0")}`;
  } else {
    s = String(dateStr || "").slice(0, 10);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  let y = Number(m[1]), mo = Number(m[2]) - 1, d = Number(m[3]);
  // Clamp a day-of-month to the actual length of (y, mo) in UTC.
  // Used for monthly/yearly recurrence so Jan 31 + 1mo → Feb 28/29 (not
  // Mar 3 via JS Date overflow), Feb 29 leap + 1yr → Feb 28 non-leap.
  // Without this, a payroll anchored on the 31st silently drifts forward
  // 2-3 days every month it crosses a shorter month.
  const clampDay = (yr, mon, day) => {
    const lastDay = new Date(Date.UTC(yr, mon + 1, 0)).getUTCDate();
    return Math.min(day, lastDay);
  };
  switch (kind) {
    case "weekly":      d += 7; break;
    case "biweekly":    d += 14; break;
    case "monthly":     mo += 1; d = clampDay(y, mo, d); break;
    case "yearly":      y += 1; d = clampDay(y, mo, d); break;
    case "custom":      d += Math.max(1, Number(days) || 0); break;
    case "semimonthly": {
      // 1st ↔ 15th, snap to month end when needed.
      if (d < 15) { d = 15; }
      else        { d = 1; mo += 1; }
      break;
    }
    default: return null;
  }
  const nd = new Date(Date.UTC(y, mo, d));
  return `${nd.getUTCFullYear()}-${String(nd.getUTCMonth() + 1).padStart(2, "0")}-${String(nd.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Load the full row snapshots for automation triggers. Rows are pulled
 * fresh from the DB after the pair-transfers pass has run, so is_transfer
 * reflects the FINAL post-pairing state. `newPlaidIds` are added rows
 * (matched by plaid_transaction_id); `adoptedIds` are already-existing
 * row ids that got promoted out of scheduled state this sync.
 */
async function pickTriggerTargets(userId, newPlaidIds, adoptedIds) {
  const targets = [];
  const cols = `t.id, t.merchant, t.category, t.amount, t.account_id,
                t.pending, t.is_transfer, t.date,
                a.type AS account_type`;
  if (newPlaidIds.size > 0) {
    const placeholders = [...newPlaidIds].map(() => "?").join(",");
    const rows = await query(
      `SELECT ${cols}
       FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id
       WHERE t.user_id = ? AND t.plaid_transaction_id IN (${placeholders})`,
      [userId, ...newPlaidIds]
    );
    targets.push(...rows);
  }
  if (adoptedIds.size > 0) {
    const placeholders = [...adoptedIds].map(() => "?").join(",");
    const rows = await query(
      `SELECT ${cols}
       FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id
       WHERE t.user_id = ? AND t.id IN (${placeholders})`,
      [userId, ...adoptedIds]
    );
    targets.push(...rows);
  }
  return targets;
}

/**
 * Ensure every recurring scheduled income template has an upcoming
 * occurrence at least `horizonDays` in the future. Called from the daily
 * worker cron. Idempotent — skips templates whose next expected date
 * already has a matching row (by recurring_parent_id + date).
 *
 * Only walks the LEAF of each recurring chain (rows with no children yet)
 * so a template that gets adopted multiple times doesn't spawn duplicate
 * futures. Bounded by MAX_HORIZON steps so a misconfigured cadence can't
 * loop forever.
 */
export async function ensureRecurringOccurrences(userId, horizonDays = 90) {
  // Cap the horizon at 90 days so recurring paycheck / rent templates
  // don't stack occurrences years into the future. Anything past a
  // quarter is projection noise the cashflow chart already refuses to
  // render, and it keeps the transactions table tidy.
  const cappedHorizon = Math.max(1, Math.min(90, horizonDays));
  const MAX_HOPS = 24;
  // Leaves: rows with a cadence and no downstream child scheduled row.
  const leaves = await query(
    `SELECT t.id, t.account_id, t.date, t.merchant, t.category, t.amount,
            t.note, t.budget_expected_income, t.recurring_kind, t.recurring_days
     FROM transactions t
     WHERE t.user_id = ?
       AND t.recurring_kind IS NOT NULL
       AND t.recurring_kind <> 'none'
       AND NOT EXISTS (
         SELECT 1 FROM transactions c
         WHERE c.recurring_parent_id = t.id
       )`,
    [userId]
  );
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() + cappedHorizon);
  const cutoffStr = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, "0")}-${String(cutoff.getDate()).padStart(2, "0")}`;
  for (const leaf of leaves) {
    // Normalise Date → "YYYY-MM-DD" (mysql2 hands back Date objects by
    // default). advanceRecurringDate does the same internally, but we
    // also compare `currentDate` string-lexicographically against the
    // cutoff so it has to be the ISO shape.
    let currentDate;
    if (leaf.date instanceof Date) {
      currentDate = `${leaf.date.getUTCFullYear()}-${String(leaf.date.getUTCMonth() + 1).padStart(2, "0")}-${String(leaf.date.getUTCDate()).padStart(2, "0")}`;
    } else {
      currentDate = String(leaf.date).slice(0, 10);
    }
    let parentId = leaf.id;
    let hops = 0;
    while (currentDate < cutoffStr && hops < MAX_HOPS) {
      const nextDate = advanceRecurringDate(currentDate, leaf.recurring_kind, leaf.recurring_days);
      if (!nextDate || nextDate <= currentDate) break;
      const r = await query(
        `INSERT INTO transactions
           (user_id, account_id, date, merchant, category, amount, note,
            is_scheduled, scheduled_at, budget_expected_income,
            recurring_kind, recurring_days, recurring_parent_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, NOW(), ?, ?, ?, ?)`,
        [userId, leaf.account_id, nextDate, leaf.merchant, leaf.category,
         leaf.amount, leaf.note || null,
         leaf.budget_expected_income || 0,
         leaf.recurring_kind, leaf.recurring_days, parentId]
      );
      parentId = r.insertId;
      currentDate = nextDate;
      hops++;
    }
  }
}

/**
 * Match unpaired transactions across the user's own accounts and give each
 * matched pair a shared `transfer_group_id`. The row that already carries an
 * `is_transfer` flag (Plaid tagged one side) drags its partner in too.
 *
 * Pairing rule: same |amount| within $0.01, opposite signs, on TWO DIFFERENT
 * accounts owned by the same user, dated within ±3 days.
 *
 * Only runs on rows that don't already have a group_id, so re-runs are
 * cheap. If a row has multiple candidate partners we pick the closest by
 * (date-delta, then id) so a user with two identical amounts spread out
 * doesn't get the wrong pairing.
 */
export async function pairInternalTransfers(userId) {
  // Pool of every non-null-account row for this user that hasn't been
  // paired yet. We keep this in memory because the O(n^2) match is trivial
  // for a single user's unpaired set (bounded by pending sync volume),
  // and it keeps the SQL simple.
  const candidates = await query(
    `SELECT id, account_id, date, amount, is_transfer
     FROM transactions
     WHERE user_id = ?
       AND account_id IS NOT NULL
       AND transfer_group_id IS NULL
     ORDER BY date DESC, id DESC`,
    [userId]
  );
  if (candidates.length < 2) return 0;

  // Bucket by date so range queries stay O(n). Key = "YYYY-MM-DD".
  const byDate = new Map();
  for (const c of candidates) {
    const key = String(c.date).slice(0, 10);
    if (!byDate.has(key)) byDate.set(key, []);
    byDate.get(key).push(c);
  }

  const DAY_MS = 86400000;
  const WINDOW_DAYS = 3;
  const CENTS_EPS = 0.01;
  const used = new Set();
  let paired = 0;

  for (const outgoing of candidates) {
    if (used.has(outgoing.id)) continue;
    // Only iterate from the "out" side (amount < 0). This avoids matching
    // the same pair twice from opposite directions.
    if (Number(outgoing.amount) >= 0) continue;

    const target = -Number(outgoing.amount);
    const anchor = new Date(String(outgoing.date));
    let best = null;
    let bestDayDelta = Infinity;

    for (let d = -WINDOW_DAYS; d <= WINDOW_DAYS; d++) {
      const probe = new Date(anchor.getTime() + d * DAY_MS);
      const key = probe.toISOString().slice(0, 10);
      const bucket = byDate.get(key);
      if (!bucket) continue;
      for (const cand of bucket) {
        if (cand.id === outgoing.id) continue;
        if (used.has(cand.id)) continue;
        if (cand.account_id === outgoing.account_id) continue;
        if (Number(cand.amount) <= 0) continue;
        if (Math.abs(Number(cand.amount) - target) > CENTS_EPS) continue;
        const dayDelta = Math.abs(d);
        // Prefer closer-in-time; tie-break by lower id (deterministic).
        if (
          dayDelta < bestDayDelta
          || (dayDelta === bestDayDelta && (!best || cand.id < best.id))
        ) {
          best = cand;
          bestDayDelta = dayDelta;
        }
      }
    }

    if (!best) continue;
    // Only auto-pair when at least one side carries Plaid's TRANSFER hint.
    // Without a signal we'd risk false positives — two coincidentally
    // equal-and-opposite unrelated transactions.
    if (!outgoing.is_transfer && !best.is_transfer) continue;

    const groupId = crypto.randomUUID();
    await query(
      `UPDATE transactions
         SET transfer_group_id = ?, is_transfer = 1
       WHERE id IN (?, ?) AND user_id = ?`,
      [groupId, outgoing.id, best.id, userId]
    );
    used.add(outgoing.id);
    used.add(best.id);
    paired++;
  }
  return paired;
}

export async function syncHoldings(userId, itemId, accessToken) {
  const resp = await plaid.investmentsHoldingsGet({ access_token: accessToken });

  for (const s of resp.data.securities) {
    await query(
      `INSERT INTO securities (plaid_security_id, name, ticker_symbol, type, close_price, currency)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), close_price = VALUES(close_price),
                                ticker_symbol = VALUES(ticker_symbol)`,
      [s.security_id, s.name || "Unknown", s.ticker_symbol || null,
       s.type || null, s.close_price || null, s.iso_currency_code || "USD"]
    );
  }

  const accountMap = new Map(
    (await query(
      "SELECT id, plaid_account_id FROM accounts WHERE user_id = ? AND plaid_item_id = ?",
      [userId, itemId]
    )).map(a => [a.plaid_account_id, a.id])
  );
  const secMap = new Map(
    (await query("SELECT id, plaid_security_id FROM securities"))
      .map(s => [s.plaid_security_id, s.id])
  );

  const accIds = [...accountMap.values()];
  if (accIds.length) {
    await query(`DELETE FROM holdings WHERE account_id IN (${accIds.map(() => "?").join(",")})`, accIds);
  }
  for (const h of resp.data.holdings) {
    const accId = accountMap.get(h.account_id);
    const secId = secMap.get(h.security_id);
    if (!accId || !secId) continue;
    await query(
      `INSERT INTO holdings (user_id, account_id, security_id, quantity, cost_basis,
                              institution_value, institution_price)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [userId, accId, secId, h.quantity, h.cost_basis || null,
       h.institution_value || 0, h.institution_price || 0]
    );
  }
  return { holdings: resp.data.holdings.length, securities: resp.data.securities.length };
}

export async function fullSyncItem(userId, itemId) {
  const item = await queryOne("SELECT * FROM plaid_items WHERE id = ? AND user_id = ?", [itemId, userId]);
  if (!item) throw new Error("Item not found");
  const token = decrypt(item.access_token_enc);
  await syncAccounts(userId, item.id, token, item.institution_name);
  const txn = await syncTransactions(userId, item.id, token);
  let inv = null;
  try { inv = await syncHoldings(userId, item.id, token); }
  catch (e) { /* item may not have investment products */ }
  // Fire the balance_changed automation trigger for this user. Empty
  // context — alert-type actions (notify_low_balance, notify_cc_utilization)
  // scan the accounts table themselves. Idempotent per-account dedup in
  // the actions prevents spam from repeated syncs that don't change the
  // situation.
  try { await runRulesForTrigger(userId, "balance_changed", {}); }
  catch { /* engine is silent-fail; belt-and-suspenders */ }
  return { transactions: txn, investments: inv };
}