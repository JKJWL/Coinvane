// SPDX-License-Identifier: AGPL-3.0-or-later
import "dotenv/config";
import { pool, query, queryOne } from "./db.js";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) UNIQUE NOT NULL,
    google_id VARCHAR(64) UNIQUE,
    picture VARCHAR(512),
    name VARCHAR(255),
    role ENUM('owner','admin','user') DEFAULT 'user',
    currency VARCHAR(8) DEFAULT 'USD',
    timezone VARCHAR(64) DEFAULT 'UTC',
    dark_mode BOOLEAN DEFAULT FALSE,
    notification_email BOOLEAN DEFAULT TRUE,
    notification_push BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── ALTER statements for upgrading existing databases ────────────
  // MariaDB 10.0+ supports IF NOT EXISTS on ADD COLUMN
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id VARCHAR(64) UNIQUE`,
  // Microsoft (Entra / MSA) sign-in — mirrors google_id. `sub` claim
  // from the ID token is a stable per-app identifier, ~ opaque GUID.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS microsoft_id VARCHAR(64) UNIQUE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS picture VARCHAR(512)`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS dark_mode BOOLEAN DEFAULT FALSE`,
  // Income tracker (Feature 4)
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS income_period VARCHAR(32) DEFAULT 'monthly'`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS income_period_days INT NULL`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS income_period_start DATE NULL`,
  // Credit usage tracker (Feature 4)
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS credit_period VARCHAR(32) DEFAULT 'monthly'`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS credit_period_days INT NULL`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS credit_period_start DATE NULL`,

  // Notification preferences — every notification type has a per-user
  // enable flag and (where applicable) a threshold. These are read by
  // notification-engine.js on each daily run.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_large_txn BOOLEAN DEFAULT TRUE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS large_txn_threshold INT DEFAULT 500`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_income BOOLEAN DEFAULT TRUE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS income_threshold INT DEFAULT 100`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_budget_warning BOOLEAN DEFAULT TRUE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS budget_warning_pct INT DEFAULT 80`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_budget_exceeded BOOLEAN DEFAULT TRUE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_goal_milestone BOOLEAN DEFAULT TRUE`,
  // Misc user prefs
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS privacy_mode BOOLEAN DEFAULT FALSE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS week_start TINYINT DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS email_frequency VARCHAR(16) DEFAULT 'daily'`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS email_weekday TINYINT DEFAULT 1`,

  `CREATE TABLE IF NOT EXISTS plaid_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    plaid_item_id VARCHAR(128) UNIQUE NOT NULL,
    access_token_enc TEXT NOT NULL,
    institution_id VARCHAR(64),
    institution_name VARCHAR(255),
    sync_cursor TEXT,
    last_sync_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS accounts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    plaid_item_id INT,
    plaid_account_id VARCHAR(128) UNIQUE,
    name VARCHAR(255) NOT NULL,
    type VARCHAR(32) NOT NULL,
    subtype VARCHAR(64),
    balance DECIMAL(14,2) NOT NULL DEFAULT 0,
    limit_amount DECIMAL(14,2),
    institution VARCHAR(255),
    last_sync_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (plaid_item_id) REFERENCES plaid_items(id) ON DELETE CASCADE,
    INDEX idx_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS transactions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    account_id INT,
    plaid_transaction_id VARCHAR(128) UNIQUE,
    date DATE NOT NULL,
    merchant VARCHAR(255) NOT NULL,
    category VARCHAR(64) NOT NULL DEFAULT 'Other',
    amount DECIMAL(14,2) NOT NULL,
    pending BOOLEAN DEFAULT FALSE,
    note TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL,
    INDEX idx_user_date (user_id, date),
    INDEX idx_category (category)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS categories (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(64) NOT NULL,
    color VARCHAR(16) NOT NULL DEFAULT '#6b7280',
    icon VARCHAR(64) DEFAULT 'Tag',
    custom BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE KEY uq_user_name (user_id, name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS budgets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    category VARCHAR(64) NOT NULL,
    amount DECIMAL(14,2) NOT NULL,
    period VARCHAR(32) DEFAULT 'monthly',
    period_start DATE NULL,
    period_days INT NULL,
    account_id INT NULL,
    sort_order INT DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    UNIQUE KEY uq_user_cat_account (user_id, category, account_id),
    INDEX idx_user_sort (user_id, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── Budget table upgrades for existing installs ────────────────
  `ALTER TABLE budgets MODIFY COLUMN period VARCHAR(32) DEFAULT 'monthly'`,
  `ALTER TABLE budgets ADD COLUMN IF NOT EXISTS period_start DATE NULL`,
  `ALTER TABLE budgets ADD COLUMN IF NOT EXISTS period_days INT NULL`,
  `ALTER TABLE budgets ADD COLUMN IF NOT EXISTS account_id INT NULL`,
  `ALTER TABLE budgets ADD COLUMN IF NOT EXISTS sort_order INT DEFAULT 0`,

  // ── Per-merchant category rules (Feature 3) ────────────────────
  // When the user re-categorises a transaction and chooses "apply to all",
  // we save a rule here. Sync.js consults this map when inserting new
  // Plaid transactions; the user's category wins over Plaid's classifier.
  `CREATE TABLE IF NOT EXISTS merchant_rules (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    merchant VARCHAR(255) NOT NULL,
    category VARCHAR(64) NOT NULL,
    is_default BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE KEY uq_user_merchant (user_id, merchant)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // is_default flag lets the "clear all merchant rules" admin action skip
  // app-shipped defaults. Currently every row is user-created (no shipped
  // defaults exist yet), so all rows have is_default=FALSE.
  `ALTER TABLE merchant_rules ADD COLUMN IF NOT EXISTS is_default BOOLEAN DEFAULT FALSE`,

  // ── Budget audit log (historical accuracy) ─────────────────────
  // One row per create/update/delete event with a full state snapshot.
  // `GET /budgets/history` resolves each past period against this table:
  // for each budget, it picks the latest audit row with effective_at <
  // periodEnd, and skips the budget if that latest row is a 'delete'.
  // budget_id is intentionally NOT a foreign key so audit rows survive
  // their parent budget being deleted.
  `CREATE TABLE IF NOT EXISTS budget_audit (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    budget_id INT NOT NULL,
    category VARCHAR(64) NOT NULL,
    amount DECIMAL(14,2) NULL,
    period VARCHAR(32) NULL,
    period_start DATE NULL,
    period_days INT NULL,
    account_id INT NULL,
    action ENUM('create','update','delete') NOT NULL,
    effective_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_user_budget_eff (user_id, budget_id, effective_at),
    INDEX idx_user_eff (user_id, effective_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS goals (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(128) NOT NULL,
    target DECIMAL(14,2) NOT NULL,
    saved DECIMAL(14,2) NOT NULL DEFAULT 0,
    deadline DATE,
    icon VARCHAR(64) DEFAULT 'Target',
    color VARCHAR(16) DEFAULT '#0ea5e9',
    account_id INT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL,
    INDEX idx_goal_account (account_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Bank-account-linked goals: when set, the goal's "saved" amount is
  // computed live from the linked account's current balance rather than
  // tracked via manual contributions. ON DELETE SET NULL so unlinking
  // an account just detaches the goal instead of cascading.
  `ALTER TABLE goals ADD COLUMN IF NOT EXISTS account_id INT NULL`,

  `CREATE TABLE IF NOT EXISTS notes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    title VARCHAR(255),
    content TEXT,
    pinned BOOLEAN DEFAULT FALSE,
    color VARCHAR(16) DEFAULT '#fef3c7',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS notifications (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    type VARCHAR(64) NOT NULL,
    icon VARCHAR(64),
    color VARCHAR(16),
    title VARCHAR(255) NOT NULL,
    body TEXT,
    read_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_user_created (user_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS securities (
    id INT AUTO_INCREMENT PRIMARY KEY,
    plaid_security_id VARCHAR(128) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL,
    ticker_symbol VARCHAR(32),
    type VARCHAR(64),
    close_price DECIMAL(14,4),
    currency VARCHAR(8) DEFAULT 'USD',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_ticker (ticker_symbol)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS holdings (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    account_id INT NOT NULL,
    security_id INT NOT NULL,
    quantity DECIMAL(20,8) NOT NULL,
    cost_basis DECIMAL(14,4),
    institution_value DECIMAL(14,2) NOT NULL,
    institution_price DECIMAL(14,4) NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    FOREIGN KEY (security_id) REFERENCES securities(id) ON DELETE CASCADE,
    INDEX idx_user (user_id),
    INDEX idx_account (account_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── App-level admin settings (DB-backed, hot-editable) ────────────
  // Stores key/value pairs that used to live exclusively in .env. Reads
  // fall back to env when a key is missing so existing deployments keep
  // working without manual seeding.
  //   "sync_interval_minutes" — overrides SYNC_INTERVAL_MINUTES at runtime
  //   "allowed_emails"        — overrides ALLOWED_EMAILS (CSV of emails)
  `CREATE TABLE IF NOT EXISTS app_settings (
    \`key\` VARCHAR(64) PRIMARY KEY,
    \`value\` TEXT,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS audit_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    action VARCHAR(64) NOT NULL,
    ip VARCHAR(45),
    user_agent VARCHAR(255),
    metadata TEXT,
    is_major BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_user_time (user_id, created_at),
    INDEX idx_action_time (action, created_at),
    INDEX idx_major_time (is_major, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // ── Role + audit upgrades for existing installs ──────────────────
  // MariaDB needs an explicit MODIFY to extend an ENUM in place.
  `ALTER TABLE users MODIFY COLUMN role ENUM('owner','admin','user') DEFAULT 'user'`,
  `ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS is_major BOOLEAN DEFAULT FALSE`,

  // ── Internal-transfer detection (Bug fix) ────────────────────────
  // When money moves between two of the user's own accounts (savings →
  // checking, etc), Plaid reports it as TWO rows — one negative on the
  // source, one positive on the destination. Both flags below get set
  // for either half of a detected pair:
  //   is_transfer         = TRUE  → excluded from income/spending rollups
  //                                 and from category-budget spent totals
  //   transfer_group_id   = UUID  → used to collapse the pair to a single
  //                                 row in the transactions list
  // Detection lives in sync.js and runs after every Plaid sync:
  //   (a) Plaid tagged the txn as TRANSFER_IN / TRANSFER_OUT       — strong signal
  //   (b) opposite-signed match on another of user's accounts       — fallback
  //       (same |amount| within $0.01, within ±3 days)
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS is_transfer BOOLEAN DEFAULT FALSE`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS transfer_group_id VARCHAR(64) NULL`,

  // ── Paystub / income breakdown (Feature: paystub detail sheet) ──
  // JSON blob attached to any positive-amount transaction. Structure:
  //   {
  //     companyName: "Foo Inc",
  //     memo: "…",
  //     earnings: [{ name, category, amount }],
  //     preTax:   [{ name, category, amount }],
  //     taxes:    [{ name, category, amount }],
  //     postTax:  [{ name, category, amount }],
  //     deposits: [{ accountId?, memo, amount }],
  //   }
  // Stored as LONGTEXT (MariaDB JSON is an alias) to keep the migration
  // simple and let us iterate the shape without more ALTERs. Server never
  // parses the payload — it's opaque to backend queries — the client owns
  // rendering + validation.
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS paystub_json LONGTEXT NULL`,

  // ── Scheduled transactions (Feature: schedule + copy + auto-match) ──
  // User-authored placeholder rows for upcoming income / bills. Rules:
  //   - is_scheduled = TRUE     → hidden from budget income, cashflow, and
  //                                notification triggers until it "arrives"
  //   - has no plaid_transaction_id (all scheduled rows are user-created)
  //   - listed in the dedicated Scheduled section at the top of the
  //     Transactions tab regardless of its `date` (which is the future
  //     expected date, not today)
  //   - sync.js's Plaid pipeline treats these as PROTECTED: real Plaid
  //     rows that match (same account, |amount| within $5, date within
  //     ±3 days) ADOPT the scheduled row instead of inserting a new one
  //     — the row keeps its id but flips is_scheduled=0 and gets the
  //     Plaid transaction_id + real merchant/date/amount stamped in.
  //   - user can toggle is_scheduled manually from the detail sheet if
  //     the matcher guesses wrong
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS is_scheduled BOOLEAN DEFAULT FALSE`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMP NULL`,

  // ── Recurring scheduled income + budget expected-income flag (D2) ──
  // Scheduled income can now REPEAT on a chosen cadence — biweekly for
  // salary, monthly for pension, etc. — so cashflow forecasting has real
  // future dates to project against. When a recurring scheduled row is
  // adopted by a real Plaid transaction (is_scheduled → 0), the worker
  // spawns the next occurrence. `budget_expected_income = 1` marks a
  // scheduled row as counting toward the budget tab's "expected income"
  // bar (see /budgets/trackers). Users tick this on paychecks so the
  // zero-based-budget slider can plan against future income instead of
  // only what's already arrived.
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS budget_expected_income BOOLEAN DEFAULT FALSE`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS recurring_kind VARCHAR(16) DEFAULT 'none'`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS recurring_days INT NULL`,
  // Link a spawned occurrence back to the row it was created from, so
  // we can walk the chain when editing the template rolls forward, and
  // so the "next occurrence" check avoids duplicating.
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS recurring_parent_id INT NULL`,

  // ── Automations (Feature: Automations tab) ──────────────────────
  // Per-user rule engine. Each rule is:
  //   trigger:    one of transaction_arrived | income_landed |
  //               period_rolled_over | daily_check | balance_changed
  //   conditions: JSON array of { field, op, value } — ALL must pass
  //   actions:    JSON array of { kind, params } — run in order
  //   enabled:    on/off without deleting the rule
  //   sort_order: user-defined execution order within a trigger
  // Author + edit is DESKTOP-ONLY per user spec; mobile just executes.
  `CREATE TABLE IF NOT EXISTS automation_rules (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(128) NOT NULL,
    trigger_type VARCHAR(32) NOT NULL,
    conditions LONGTEXT,
    actions LONGTEXT,
    enabled BOOLEAN DEFAULT TRUE,
    sort_order INT DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_user_trigger (user_id, trigger_type, enabled)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Per-user PRIVATE history of rule fires. Kept separate from
  // audit_log (which is admin/security-scoped) per user requirement:
  // "Nothing in audit log should fire for peoples personal automations".
  // Worker prunes rows older than 30 days daily (idx_user_fired covers
  // the retention scan).
  `CREATE TABLE IF NOT EXISTS automation_history (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    rule_id INT NULL,
    rule_name VARCHAR(128),
    status ENUM('success','error','skipped') NOT NULL,
    summary VARCHAR(255),
    error_message TEXT,
    transaction_id INT NULL,
    budget_id INT NULL,
    goal_id INT NULL,
    acknowledged BOOLEAN DEFAULT FALSE,
    fired_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_user_fired (user_id, fired_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Sticky error flag: set when an automation errors on this row. Only
  // clears when the user acknowledges the error in the Automations tab.
  // Surfaced as a red "Error" pill on the txn with a tooltip pointing
  // the user at Automation history.
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS has_automation_error BOOLEAN DEFAULT FALSE`,

  // ── Automations Stage 4: budget rules ───────────────────────────
  // rollover_credit is a one-time per-period adjustment on top of the
  // budget's standing amount. Effective cap = amount + rollover_credit.
  //   - rollover_unused_budget action SETS this at period boundary
  //   - seasonal_bump action ADDS to it if the current period's month
  //     matches
  //   - move_budget_slack action shifts it between two budgets
  // Kept simple on purpose: no per-period audit trail of what changed, no
  // audit table beyond automation_history. If a rule stops firing, the
  // credit just... freezes at its last value until another rule touches
  // it or the user edits the budget.
  `ALTER TABLE budgets ADD COLUMN IF NOT EXISTS rollover_credit DECIMAL(14,2) DEFAULT 0`,

  // Per-user "last master-period start we processed" — the daily cron
  // uses this to fire period_rolled_over EXACTLY ONCE per boundary
  // (rather than once per cron tick). Nullable so brand-new users
  // don't trigger a bogus rollover on their first cron run.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS last_budget_period_processed DATE NULL`,

  // Goals archived-at timestamp (Stage 6: archive_completed_goals).
  // GET /goals excludes rows with archived_at set by default, so
  // completed goals disappear from the main list without losing
  // history / audit context.
  `ALTER TABLE goals ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP NULL`,

  // ── Receipt attachments (1:1 per transaction) ─────────────────────
  // Filesystem-backed. The columns are the entire row metadata; the
  // actual image lives at attachment_path (relative to the shared
  // uploads volume mounted into backend + worker at /data/attachments).
  //   - Only PNG / JPG. Enforced at upload.
  //   - Max 5 MB. Enforced at upload.
  //   - Replace-on-reupload: same row updated, old file unlinked.
  //   - Split children can't have their own — enforced by checking
  //     `note LIKE '[Split from #%'` at upload time. The parent gets
  //     the receipt; children reference the parent for print.
  //   - has_attachment denormalised for fast "receipts first" sorts.
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS has_attachment TINYINT DEFAULT 0`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS attachment_path VARCHAR(255) NULL`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS attachment_mimetype VARCHAR(64) NULL`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS attachment_size INT NULL`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS attachment_uploaded_at TIMESTAMP NULL`,

  // Upload log — used purely for rate-limit windowing. Two windows:
  //   3 uploads per transaction per 5 minutes
  //   50 uploads per user per 30 minutes
  // Rows older than 30 minutes are pruned lazily on each rate check.
  `CREATE TABLE IF NOT EXISTS attachment_upload_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    transaction_id INT NOT NULL,
    uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_user_time (user_id, uploaded_at),
    INDEX idx_txn_time (transaction_id, uploaded_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── Bills (recurring outgoing obligations) ────────────────────────
  // Distinct from scheduled_transactions in three ways:
  //   1. Recurring template that regenerates each cycle
  //   2. Per-cycle "paid?" state, variance vs rolling average
  //   3. Dashboard surfaces "due this week" / "paid this cycle"
  // Auto-match: on each transaction arrival we look for an unpaid cycle
  // whose merchant_pattern matches the txn merchant + amount within
  // tolerance, and mark it paid. Manual fallback is always available.
  `CREATE TABLE IF NOT EXISTS bills (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(128) NOT NULL,
    category VARCHAR(64) DEFAULT 'Bills',
    cycle VARCHAR(16) NOT NULL DEFAULT 'monthly',
    cycle_days INT NULL,
    cycle_anchor DATE NOT NULL,
    expected_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    average_amount DECIMAL(14,2) NULL,
    account_id INT NULL,
    autopay TINYINT DEFAULT 0,
    account_hint VARCHAR(32) NULL,
    min_payment DECIMAL(14,2) NULL,
    merchant_pattern VARCHAR(128) NULL,
    notes VARCHAR(500) NULL,
    archived_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_user_active (user_id, archived_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Per-cycle history. One row per bill per billing cycle. cycle_start
  // is the anchor for that cycle; due_date is when we expect to pay
  // (usually cycle_end - a few days, but simplest = cycle_end).
  //   paid_at NULL  = unpaid (may be upcoming or overdue)
  //   paid_at set   = paid, with paid_amount + variance_pct populated
  //   skipped = 1   = user marked "skip this cycle" (doesn't count as unpaid)
  // ── User preference: cashflow forecast visibility ───────────────
  // Default TRUE so new users see it out of the box. Settings-panel
  // toggle just PATCHes /auth/me with this field.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS show_cashflow_forecast BOOLEAN DEFAULT TRUE`,

  // ── Loans (debt-payoff tracking) ─────────────────────────────────
  // Sits alongside goals conceptually (the Goals tab hosts a second
  // section for these). current_balance is authoritative for payoff
  // math and is manually updated by the user OR auto-decremented on
  // Plaid loan-account balance changes when linked_account_id is set.
  `CREATE TABLE IF NOT EXISTS loans (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(128) NOT NULL,
    loan_type VARCHAR(24) DEFAULT 'other',
    principal DECIMAL(14,2) NOT NULL,
    current_balance DECIMAL(14,2) NOT NULL,
    apr DECIMAL(6,3) NOT NULL DEFAULT 0,
    term_months INT NOT NULL DEFAULT 0,
    monthly_payment DECIMAL(14,2) NOT NULL DEFAULT 0,
    start_date DATE NOT NULL,
    linked_account_id INT NULL,
    notes VARCHAR(500) NULL,
    archived_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_user_active (user_id, archived_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── Reconciliation flow (Stage 1: parity with Quicken statement match) ──
  // One row per finished statement pass on a single account. While a
  // reconciliation is in-progress (status='draft'), the user ticks
  // transactions off; when the "difference" between the account's
  // cleared-total and the statement's ending balance hits zero, the user
  // finalizes and status flips to 'locked'. Locked reconciliations are
  // immutable and their transactions are frozen at reconciliation_id.
  // Transactions can only belong to ONE finalized reconciliation per
  // account — enforced at the app layer (checked on toggle).
  `CREATE TABLE IF NOT EXISTS reconciliations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    account_id INT NOT NULL,
    statement_date DATE NOT NULL,
    statement_ending_balance DECIMAL(14,2) NOT NULL,
    starting_balance DECIMAL(14,2) NOT NULL DEFAULT 0,
    cleared_total DECIMAL(14,2) NOT NULL DEFAULT 0,
    txn_count INT NOT NULL DEFAULT 0,
    status ENUM('draft','locked') NOT NULL DEFAULT 'draft',
    locked_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    INDEX idx_user_account (user_id, account_id, statement_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Cleared bit on the transaction. reconciliation_id points at the locked
  // pass that captured this txn (NULL while it's ticked in a draft — only
  // gets stamped on finalize).
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS cleared TINYINT DEFAULT 0`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS reconciliation_id INT NULL`,

  // ── Tax tagging (Stage 1: parity with Quicken tax schedules) ──────
  // tax_schedule on categories = 'A' | 'B' | 'C' | 'D' | 'E' | NULL
  //   A = itemized deductions (mortgage int, SALT, charity, medical)
  //   B = interest & dividends income
  //   C = business income/expense
  //   D = capital gains
  //   E = rental / royalty
  // is_deductible on individual transactions overrides the category default
  // when the user manually flags one (e.g. a business meal on a personal
  // card). The tax-summary endpoint uses:
  //   effective_deductible = t.is_deductible OR c.tax_schedule IS NOT NULL
  `ALTER TABLE categories ADD COLUMN IF NOT EXISTS tax_schedule VARCHAR(2) NULL`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS is_deductible TINYINT DEFAULT 0`,

  // ── Register UX (Stage 4a: check#, void, flag) ─────────────────────
  // check_number: paper check tracking (also filled from QIF 'N' code)
  // voided_at: Quicken-style void state — row stays visible but every
  //   aggregation (budgets / cashflow / by-category / net-worth / tax)
  //   filters it out.
  // flag_color: one of null | 'red' | 'orange' | 'amber' | 'emerald' |
  //   'sky' | 'violet' | 'rose'. Free-form tag for review workflows;
  //   saved views can filter on it.
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS check_number VARCHAR(32) NULL`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS voided_at TIMESTAMP NULL`,
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS flag_color VARCHAR(16) NULL`,

  // display_name overrides the raw merchant string on rendering (Quicken
  // "payee rename"). Categorization still keys off the raw merchant.
  `ALTER TABLE merchant_rules ADD COLUMN IF NOT EXISTS display_name VARCHAR(255) NULL`,

  // Forced type (D3) — when set, sync.js flips is_transfer on every
  // matching Plaid insert regardless of Plaid's own classification.
  // Values: 'income', 'expense', 'transfer', or NULL for "don't force".
  // Persists across syncs so a merchant that Plaid keeps mis-categorising
  // (frequent false transfer flag on a store) can be settled once.
  `ALTER TABLE merchant_rules ADD COLUMN IF NOT EXISTS forced_type VARCHAR(16) NULL`,

  // ── Stage B: bill reminders + cashflow alert prefs ────────────────
  //   notify_bill_reminders / notify_bill_days_before: reminders fire N
  //     days before every open bill cycle's due_date. Uses the same
  //     master email-on switch as the other notification prefs.
  //   notify_cashflow_enabled / notify_cashflow_min:
  //     runs the forecast pipeline daily; if the projected balance dips
  //     below `min` in the next 30 days, a single notification fires
  //     (one per day per user, so it doesn't spam).
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_bill_reminders BOOLEAN DEFAULT TRUE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_bill_days_before INT DEFAULT 3`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_cashflow_enabled BOOLEAN DEFAULT FALSE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_cashflow_min INT DEFAULT 0`,

  //   notify_budget_usage_enabled / notify_budget_usage_pct:
  //     alert when TOTAL spend across every category budget this period
  //     crosses `pct` % of the zero-based basis (expected income when set,
  //     else current income). Distinct from notify_budget_warning which
  //     fires on individual per-category budgets — this one is the
  //     overall "you're burning through your income" signal.
  //     Once-per-period dedup lives in generateNotifications so a
  //     repeated overshoot doesn't re-notify daily.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_budget_usage_enabled BOOLEAN DEFAULT FALSE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_budget_usage_pct INT DEFAULT 90`,

  // Push cadence mirrors email_frequency. Instant means alerts push the
  // moment their trigger is detected (inline in sync.js for txn-driven
  // alerts, immediate for anything else). Daily = fires on the 8AM cron
  // pass. Weekly = only on the user's email_weekday. Defaults to daily
  // so upgrading users don't get spammed by an inline hook change.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS push_frequency VARCHAR(16) DEFAULT 'daily'`,

  // Biometric app-lock (D12). When enabled AND the user has at least one
  // enrolled webauthn credential, the PWA shows a lock screen over the app
  // until FaceID/TouchID succeeds. Doesn't gate the JWT itself — an
  // expired session still falls back to Google SSO. Mobile-only UX
  // (frontend hides the setting on desktop).
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS biometric_lock_enabled BOOLEAN DEFAULT FALSE`,

  // One row per (user, device) WebAuthn credential. credential_id is
  // the platform-authenticator's opaque id (up to 1023 bytes per spec,
  // but iOS + Android produce ~64 bytes; 512 gives generous headroom).
  // public_key is CBOR-encoded COSE key material.
  `CREATE TABLE IF NOT EXISTS webauthn_credentials (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    credential_id VARBINARY(512) NOT NULL,
    public_key BLOB NOT NULL,
    counter INT UNSIGNED DEFAULT 0,
    transports VARCHAR(128) NULL,
    device_name VARCHAR(128) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMP NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE KEY uq_cred (credential_id(255)),
    INDEX idx_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Optional grouping on categories (Groceries + Restaurants → "Food").
  // Group is display-only: budgets, rules, and by-category totals still
  // key off the leaf category name. Nullable so existing rows are
  // ungrouped by default.
  `ALTER TABLE categories ADD COLUMN IF NOT EXISTS group_name VARCHAR(64) NULL`,
  // True subcategories — a category can reference another as its parent.
  // Storage-hierarchical; the byCategory pie and budgets still key off
  // leaf name for aggregation, but the frontend picker groups children
  // under their parent so ("Auto:Fuel" + "Auto:Insurance" + "Auto:Repair")
  // read cleanly.
  `ALTER TABLE categories ADD COLUMN IF NOT EXISTS parent_id INT NULL`,

  // ── Stage C polish: exclude specific income rows from the master
  // period's income total. Zero-based budget + income tracker still
  // display the transaction; it just doesn't feed the "income this
  // period" bar. Useful for tax refunds, gifts, and other one-offs
  // you'd rather not budget from.
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS exclude_from_budget_income BOOLEAN DEFAULT FALSE`,

  // Mark Present on a scheduled row credits the account balance and
  // stamps this timestamp. For Plaid-linked accounts, the user's credit
  // is layered ON TOP of whatever Plaid reports — syncAccounts in
  // sync.js re-applies these sums after accountsGet overwrites the
  // balance so the credit stays sticky until Plaid actually delivers
  // the matching real transaction. tryAdoptManual then adopts the row
  // (clearing nothing — flag stays so the frontend can show a green
  // checkmark distinguishing "arrived and marked-present" from "plain
  // Plaid arrival"). Cleared on re-schedule (PATCH 0→1) and on DELETE.
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS manually_marked_present_at TIMESTAMP NULL`,

  // Stamped once by the daily cron the first time a marked-present row
  // crosses the user's notify_marked_present_stale_days threshold. Once
  // stamped, that row never notifies again (no daily nag). Cleared when
  // the row's "stale" state goes away: Plaid finally adopts the row
  // (tryAdoptManual), user un-marks it (PATCH /:id/scheduled 0→1), or
  // the row is deleted. Decoupled from manually_marked_present_at so
  // we can track "notified but still pending" separately from "marked
  // present" itself.
  `ALTER TABLE transactions ADD COLUMN IF NOT EXISTS stale_notified_at TIMESTAMP NULL`,

  // Stale-marked-present notification controls (per-user).
  //   notify_marked_present_stale       — toggle (default on)
  //   notify_marked_present_stale_days  — 15/30/60/90 — how long a
  //     marked-present row can sit un-adopted before the user wants
  //     to hear about it. Default 60 (sits above typical Plaid delivery
  //     delay but below the "I totally forgot" threshold).
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_marked_present_stale BOOLEAN DEFAULT TRUE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_marked_present_stale_days INT DEFAULT 60`,

  // Loan-record ⇄ payment-source account link. When set, /loans/:id/pay
  // also posts an outflow transaction on the referenced account so the
  // payment shows up on cashflow / budgets automatically.
  `ALTER TABLE loans ADD COLUMN IF NOT EXISTS account_id INT NULL`,

  // ── Stage C: account subtypes + business flag ────────────────────
  // subtype was already a VARCHAR(32) — we just start filling it with a
  // whitelist (retirement / hsa / 529 / heloc / property / business).
  // is_business flags an account as being for a sole prop / freelance
  // Schedule C business, so its transactions can be surfaced separately
  // on the tax summary.
  `ALTER TABLE accounts ADD COLUMN IF NOT EXISTS is_business BOOLEAN DEFAULT FALSE`,

  // ── Stage C: property appreciation ───────────────────────────────
  // Existing depreciation_method / declining_rate can now describe
  // upward growth via a new enum value. We can't ALTER ENUM in place
  // with IF NOT EXISTS, so this lives in SOFT_SCHEMA below wrapped in
  // try/catch. The rate reuses declining_rate — positive means annual
  // growth percentage.

  // Split templates — named recurring split shapes ("Paycheck 60/40").
  // Rows in split_template_lines hold each leg; sum of leg amounts /
  // percentages is the full template amount.
  `CREATE TABLE IF NOT EXISTS split_templates (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(64) NOT NULL,
    kind ENUM('percent', 'fixed') NOT NULL DEFAULT 'percent',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS split_template_lines (
    id INT AUTO_INCREMENT PRIMARY KEY,
    template_id INT NOT NULL,
    category VARCHAR(64) NOT NULL,
    amount DECIMAL(14,2) NULL,
    percent DECIMAL(6,2) NULL,
    note VARCHAR(255) NULL,
    sort_order INT DEFAULT 0,
    FOREIGN KEY (template_id) REFERENCES split_templates(id) ON DELETE CASCADE,
    INDEX idx_template (template_id, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Saved register views — persist a filter+sort+flag combo the user
  // can re-apply from a dropdown. config is a small JSON blob rendered
  // by the frontend; server treats it as opaque.
  `CREATE TABLE IF NOT EXISTS saved_views (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(64) NOT NULL,
    config LONGTEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── Escrow breakdown on loans (Stage 2: mortgage PITI) ────────────
  // Monthly amounts. Sum of these + principal/interest = total PITI.
  // monthly_payment continues to represent P&I only so amortization math
  // stays clean; the UI stacks these on top for display.
  `ALTER TABLE loans ADD COLUMN IF NOT EXISTS escrow_tax DECIMAL(14,2) DEFAULT 0`,
  `ALTER TABLE loans ADD COLUMN IF NOT EXISTS escrow_insurance DECIMAL(14,2) DEFAULT 0`,
  `ALTER TABLE loans ADD COLUMN IF NOT EXISTS escrow_pmi DECIMAL(14,2) DEFAULT 0`,
  `ALTER TABLE loans ADD COLUMN IF NOT EXISTS escrow_other DECIMAL(14,2) DEFAULT 0`,

  // ── Investment lot tracking (Stage 3: cost basis + wash sales) ────
  // One row per purchase event of a security in a specific brokerage
  // account. `remaining_quantity` decrements on each disposal so this
  // table is the source of truth for "how many shares of this lot are
  // still open". Disposals get their own row for realized gain reporting.
  //
  // security_id / account_id are FK'd to the SAME tables Plaid syncs into,
  // so lots created before Plaid re-syncs the account keep referring to
  // the same underlying security/account rows.
  `CREATE TABLE IF NOT EXISTS holding_lots (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    security_id INT NOT NULL,
    account_id INT NULL,
    acquired_date DATE NOT NULL,
    original_quantity DECIMAL(20,8) NOT NULL,
    remaining_quantity DECIMAL(20,8) NOT NULL,
    cost_basis_per_share DECIMAL(14,4) NOT NULL,
    method ENUM('fifo','lifo','specific') NOT NULL DEFAULT 'specific',
    notes VARCHAR(255) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (security_id) REFERENCES securities(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL,
    INDEX idx_user_sec (user_id, security_id, acquired_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── Assets (Stage 3d: vehicles / valuables + depreciation) ────────
  // Tracked outside of `accounts` because they're not bank-account-shaped:
  // no transactions, no linked institution. But they DO count toward net
  // worth. current_value is authoritative (persisted) so a user who
  // overrides the depreciated number keeps that override; the compute
  // path only runs when the user asks for "refresh depreciation".
  //   depreciation_method:
  //     none            → static value the user maintains manually
  //     straight_line   → drops evenly from acquired_value to salvage_value
  //                       over useful_life_years
  //     declining_balance → 20%/yr (or override) of remaining value
  `CREATE TABLE IF NOT EXISTS assets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(128) NOT NULL,
    kind VARCHAR(32) NOT NULL DEFAULT 'other',
    acquired_date DATE NOT NULL,
    acquired_value DECIMAL(14,2) NOT NULL,
    current_value DECIMAL(14,2) NOT NULL,
    salvage_value DECIMAL(14,2) DEFAULT 0,
    useful_life_years DECIMAL(6,2) DEFAULT 0,
    depreciation_method ENUM('none','straight_line','declining_balance') NOT NULL DEFAULT 'none',
    declining_rate DECIMAL(5,2) DEFAULT 20.00,
    notes VARCHAR(500) NULL,
    archived_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    loan_account_id INT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (loan_account_id) REFERENCES accounts(id) ON DELETE SET NULL,
    INDEX idx_user_active (user_id, archived_at),
    INDEX idx_loan_account (loan_account_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Damage / impairment events for an asset. Each row is one incident
  // (fender-bender, hail, scratch) with a positive value_impact that is
  // subtracted from the asset's current_value at the time of logging.
  // Repair events use a NEGATIVE value_impact to add value back.
  `CREATE TABLE IF NOT EXISTS asset_damage_events (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    asset_id INT NOT NULL,
    event_date DATE NOT NULL,
    description VARCHAR(255) NOT NULL,
    value_impact DECIMAL(14,2) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE CASCADE,
    INDEX idx_asset (asset_id, event_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── Saved reports (Stage 3c: custom report builder) ──────────────
  `CREATE TABLE IF NOT EXISTS saved_reports (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(128) NOT NULL,
    config LONGTEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Realized-gain disposals. Each row references the lot the shares were
  // pulled from. Wash-sale flag is a boolean computed at insert time (any
  // purchase of the same security within ±30 days of disposal_date at a
  // loss taints this disposal).
  `CREATE TABLE IF NOT EXISTS lot_disposals (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    lot_id INT NOT NULL,
    security_id INT NOT NULL,
    disposal_date DATE NOT NULL,
    quantity DECIMAL(20,8) NOT NULL,
    price_per_share DECIMAL(14,4) NOT NULL,
    realized_gain DECIMAL(14,4) NOT NULL,
    is_wash_sale TINYINT DEFAULT 0,
    disallowed_loss DECIMAL(14,4) DEFAULT 0,
    notes VARCHAR(255) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (lot_id) REFERENCES holding_lots(id) ON DELETE CASCADE,
    INDEX idx_user_sec_date (user_id, security_id, disposal_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Wash-sale disallowed-loss amount (portion of the realized loss disallowed
  // by matching purchases in the ±30 day window). Older rows get 0.
  `ALTER TABLE lot_disposals ADD COLUMN IF NOT EXISTS disallowed_loss DECIMAL(14,4) DEFAULT 0`,

  // Per-type once-per-day push dedup. Once a notification of a given
  // type has fired a lock-screen alert today, subsequent cron sweeps
  // and inline events skip the push (row still gets inserted so the
  // bell shows every alert). Cleared implicitly by the "today" filter.
  // Index lives in SOFT_SCHEMA since MariaDB pre-10.5 doesn't support
  // IF NOT EXISTS on ADD INDEX.
  `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS pushed_at TIMESTAMP NULL`,

  // One-time email sign-in tokens (Sign In With One Time Link).
  //   token_hash — SHA-256 hex of the random 48-byte token that was
  //                mailed. We store the hash, not the token, so a DB
  //                dump can't be used to hijack outstanding links.
  //   email      — the address the link was mailed to. Not FK'd to
  //                users because a valid allowlisted email might not
  //                have a row yet (first-time sign-in via link).
  //   requester_ip — for audit + rate-limit forensics; nullable if
  //                behind a proxy that didn't forward.
  //   used_at    — stamped on redeem; second attempt returns 410.
  //   expires_at — creation + 15 min. Verify path rejects when past.
  `CREATE TABLE IF NOT EXISTS email_signin_tokens (
    id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) NOT NULL,
    token_hash CHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMP NOT NULL,
    used_at TIMESTAMP NULL,
    requester_ip VARCHAR(45) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_email_created (email, created_at),
    INDEX idx_expires (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Cross-context sign-in handoff codes. Issued when the one-time
  // sign-in link is redeemed in a browser tab; entered manually into
  // the installed PWA on the same device (Safari tab and Home Screen
  // PWA have separate storage on iOS, so this is the only way to
  // bridge them without a native app). Stored as SHA-256 hex of the
  // short user-facing code. Short-lived (10 min) and one-time-use.
  `CREATE TABLE IF NOT EXISTS signin_handoff_codes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    code_hash CHAR(64) NOT NULL UNIQUE,
    user_id INT NOT NULL,
    expires_at TIMESTAMP NOT NULL,
    used_at TIMESTAMP NULL,
    issued_ip VARCHAR(45) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_expires_handoff (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // Existing deployments — add issued_ip to any signin_handoff_codes
  // table that pre-dates the strict-IP binding. Idempotent.
  `ALTER TABLE signin_handoff_codes ADD COLUMN IF NOT EXISTS issued_ip VARCHAR(45) NULL`,

  // .cvn import — record the source's original account name so that
  // when the user later re-links via Plaid, we can auto-detect a
  // manual account that used to be Plaid-linked pre-import and
  // suggest a merge. Immutable after import (user renames of the
  // manual account row don't affect this).
  `ALTER TABLE accounts ADD COLUMN IF NOT EXISTS imported_original_name VARCHAR(255) NULL`,
  `ALTER TABLE accounts ADD COLUMN IF NOT EXISTS imported_original_institution VARCHAR(255) NULL`,

  `CREATE TABLE IF NOT EXISTS bill_cycles (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    bill_id INT NOT NULL,
    cycle_start DATE NOT NULL,
    cycle_end DATE NOT NULL,
    due_date DATE NOT NULL,
    expected_amount DECIMAL(14,2) NOT NULL,
    paid_at TIMESTAMP NULL,
    paid_amount DECIMAL(14,2) NULL,
    matched_txn_id INT NULL,
    skipped TINYINT DEFAULT 0,
    variance_pct DECIMAL(6,2) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE CASCADE,
    INDEX idx_user_open (user_id, paid_at, cycle_end),
    INDEX idx_bill_start (bill_id, cycle_start)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── Web Push subscriptions (D10) ──────────────────────────────
  // One row per (user, device) subscription. `endpoint` is the browser-
  // supplied URL the push service (Google/Apple/Mozilla) delivers to;
  // `p256dh` + `auth` are the client-generated keys used to end-to-end
  // encrypt the payload so the push service can't read it.
  // `user_agent` is captured for the user-facing "manage devices" list.
  // The unique key on endpoint prevents dupes when the same device
  // subscribes twice; ON DUPLICATE UPDATE handles rotation.
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    endpoint VARCHAR(500) NOT NULL,
    p256dh VARCHAR(255) NOT NULL,
    auth VARCHAR(255) NOT NULL,
    user_agent VARCHAR(255) NULL,
    last_used_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE KEY uq_endpoint (endpoint),
    INDEX idx_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── Admin broadcasts (D4) — desktop-only yellow-slip banner ──
  // Instance-wide messages authored by admins/owners. Users see all
  // active broadcasts until they dismiss them (per-user client-side
  // dismiss via localStorage — not persisted server-side because it's
  // ephemeral UI state and doesn't need to survive device swaps).
  // Severity drives colour on the frontend: info-sky, warning-amber,
  // critical-rose.
  `CREATE TABLE IF NOT EXISTS admin_broadcasts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    message TEXT NOT NULL,
    severity ENUM('info','warning','critical') NOT NULL DEFAULT 'info',
    created_by INT NULL,
    expires_at TIMESTAMP NULL,
    archived_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    INDEX idx_active (archived_at, expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ── Joint accounts (household sharing) ─────────────────────────
  // Opt-in per-owner feature that lets an owner invite another email
  // to view/edit their instance. Guest-only users (invited but not
  // on the main allowlist) are marked is_guest_only and can only
  // access shared contexts — never a personal instance. The owner
  // toggles the whole feature on/off via joint_enabled; when off, no
  // shares can be created and the frontend hides every joint UI.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_guest_only BOOLEAN DEFAULT FALSE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS joint_enabled BOOLEAN DEFAULT FALSE`,

  // Category-budget behavior toggle. Default is FALSE — historical
  // Coinvane behavior where credit-card transactions were excluded
  // from category budgets to avoid double-counting swipe + payment
  // (see routes/budgets.js header). When flipped TRUE, credit swipes
  // count toward category-budget spent, and the /:id/transactions
  // list surfaces them with a `is_credit_account` flag so the UI can
  // render a rose "(Credit)" pill.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS include_credit_in_budgets BOOLEAN DEFAULT FALSE`,

  // Which method the user actually used on their LAST successful
  // sign-in — surfaced in Settings → Account under "Signed in with X".
  // Values: 'google' | 'microsoft' | 'one_time_link'. Null on
  // migrated-existing users until they next sign in.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS last_signin_method VARCHAR(32) NULL`,

  // Pending invitations (email is not yet a user, or hasn't clicked
  // through to redeem). Token is sha256-hashed at rest, raw value
  // only in the invite email. 7-day expiry. Once redeemed, an
  // account_shares row is created and this row is retained for audit
  // with accepted_at stamped.
  `CREATE TABLE IF NOT EXISTS joint_invitations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    owner_user_id INT NOT NULL,
    invitee_email VARCHAR(255) NOT NULL,
    token_hash CHAR(64) NOT NULL UNIQUE,
    permissions VARCHAR(32) NOT NULL DEFAULT 'editor',
    expires_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    accepted_at TIMESTAMP NULL,
    revoked_at TIMESTAMP NULL,
    FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_owner (owner_user_id),
    INDEX idx_email (invitee_email)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Accepted shares — the guest can now access the owner's context.
  // permissions is 'viewer' (read-only) or 'editor' (read/write on
  // non-admin surfaces). Owner-only ops (invite more guests, clear
  // data, admin panel, revoke shares) are always denied to guests.
  `CREATE TABLE IF NOT EXISTS joint_shares (
    id INT AUTO_INCREMENT PRIMARY KEY,
    owner_user_id INT NOT NULL,
    guest_user_id INT NOT NULL,
    permissions VARCHAR(32) NOT NULL DEFAULT 'editor',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMP NULL,
    UNIQUE KEY uq_owner_guest (owner_user_id, guest_user_id),
    FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (guest_user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_guest (guest_user_id),
    INDEX idx_active (owner_user_id, revoked_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Guest-action audit log — rendered inline in the owner's Sharing
  // settings section (per user's explicit request). Owner sees who
  // did what and when within their instance.
  `CREATE TABLE IF NOT EXISTS joint_audit_log (
    id INT AUTO_INCREMENT PRIMARY KEY,
    owner_user_id INT NOT NULL,
    actor_user_id INT NOT NULL,
    action VARCHAR(64) NOT NULL,
    target_type VARCHAR(32) NULL,
    target_id INT NULL,
    meta TEXT NULL,
    at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_owner_time (owner_user_id, at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

const DEFAULT_CATEGORIES = [
  ["Groceries", "#10b981", "Utensils"], ["Restaurants", "#f59e0b", "Coffee"],
  ["Gas & Fuel", "#ef4444", "Car"], ["Entertainment", "#ec4899", "Film"],
  ["Shopping", "#8b5cf6", "ShoppingBag"], ["Utilities", "#3b82f6", "Zap"],
  ["Subscriptions", "#06b6d4", "Repeat"], ["Health & Fitness", "#f43f5e", "Heart"],
  ["Income", "#10b981", "DollarSign"], ["Travel", "#0ea5e9", "Plane"],
  ["Home", "#a855f7", "Home"], ["Transfer", "#64748b", "ArrowUpRight"],
  ["Other", "#6b7280", "Briefcase"],
];

// "Soft" statements that may fail on a fresh DB (e.g. dropping an index
// that doesn't exist). We swallow the error so re-runs stay idempotent.
const SOFT_SCHEMA = [
  // Swap the old single-column unique key for the new composite one on budgets.
  // The composite key was created by the CREATE TABLE; if the old index also
  // exists (from a pre-upgrade install), drop it.
  `ALTER TABLE budgets DROP INDEX uq_user_cat`,
  // Older deployments got the goals.account_id column added by the
  // idempotent ALTER above but without the FK / index — add them here.
  // Both fail silently on fresh DBs where the CREATE TABLE already
  // included them.
  `ALTER TABLE goals ADD INDEX idx_goal_account (account_id)`,
  `ALTER TABLE goals ADD CONSTRAINT fk_goals_account
     FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL`,
  // Transfer-group index — MariaDB pre-10.5 doesn't support IF NOT EXISTS on
  // ADD INDEX, so this lives in SOFT_SCHEMA and errors are swallowed on
  // subsequent runs where the index already exists.
  `ALTER TABLE transactions ADD INDEX idx_transfer_group (transfer_group_id)`,
  // Adopt-match lookup runs on every Plaid insert, so this index is
  // load-bearing (user_id, account_id, is_scheduled, date).
  `ALTER TABLE transactions ADD INDEX idx_scheduled_match (user_id, account_id, is_scheduled, date)`,
  // Recurring-parent chain lookup — used when a scheduled row is adopted
  // and the worker needs to see if the next occurrence has already been
  // spawned. Errors swallowed on subsequent runs where the index exists.
  `ALTER TABLE transactions ADD INDEX idx_recurring_parent (recurring_parent_id)`,
  // Push-dedup lookup — per-user per-type "was this pushed today".
  `ALTER TABLE notifications ADD INDEX idx_pushed_at (user_id, type, pushed_at)`,
  // Assets → loan-account link (added post-1.7). Silent no-op on fresh DBs
  // where the CREATE TABLE already declared these.
  `ALTER TABLE assets ADD INDEX idx_loan_account (loan_account_id)`,
  `ALTER TABLE assets ADD CONSTRAINT fk_assets_loan_account
     FOREIGN KEY (loan_account_id) REFERENCES accounts(id) ON DELETE SET NULL`,
  // Stage C: extend the depreciation_method ENUM to include
  // "appreciating" (positive growth). Applied via MODIFY COLUMN because
  // ALTER ENUM doesn't support IF NOT EXISTS. Errors swallowed on fresh
  // DBs where the CREATE TABLE hasn't yet been amended.
  `ALTER TABLE assets MODIFY COLUMN depreciation_method
     ENUM('none','straight_line','declining_balance','appreciating')
     NOT NULL DEFAULT 'none'`,
  // Categories → self-FK for subcategories. Fresh DBs where the
  // CREATE TABLE already includes this will fail silently.
  `ALTER TABLE categories ADD INDEX idx_parent (parent_id)`,
  `ALTER TABLE categories ADD CONSTRAINT fk_categories_parent
     FOREIGN KEY (parent_id) REFERENCES categories(id) ON DELETE SET NULL`,
];

async function run() {
  console.log("Running migrations...");
  for (const stmt of SCHEMA) {
    await query(stmt);
  }
  for (const stmt of SOFT_SCHEMA) {
    try { await query(stmt); }
    catch (e) { /* expected on fresh DBs */ }
  }
  console.log("Schema OK.");

  // Backfill budget_audit for any pre-existing budgets that have no audit
  // history yet. Seeds one 'create' row at the original created_at so the
  // history endpoint can resolve periods that pre-date the audit table.
  // Idempotent: only inserts rows missing from budget_audit, so re-runs
  // after migrations do nothing.
  const orphans = await query(
    `SELECT b.id, b.user_id, b.category, b.amount, b.period, b.period_start,
            b.period_days, b.account_id, b.created_at
     FROM budgets b
     LEFT JOIN budget_audit ba ON ba.budget_id = b.id
     WHERE ba.id IS NULL`
  );
  if (orphans.length > 0) {
    for (const b of orphans) {
      await query(
        `INSERT INTO budget_audit
           (user_id, budget_id, category, amount, period, period_start,
            period_days, account_id, action, effective_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'create', ?)`,
        [b.user_id, b.id, b.category, b.amount, b.period, b.period_start,
         b.period_days, b.account_id, b.created_at]
      );
    }
    console.log(`Backfilled budget_audit: ${orphans.length} budget(s).`);
  }

  // ── Owner backfill ──────────────────────────────────────────────
  // Single-instance deployments need exactly one owner. If none exists
  // yet, promote the oldest admin. If there are also no admins (e.g. an
  // old deployment where the seed code never set role='admin' for the
  // first user — or that row was manually edited), fall through and
  // promote the lowest-id user instead. The "oldest user is the owner"
  // assumption matches the single-tenant pattern this app is built for.
  const existingOwner = await queryOne(
    "SELECT id FROM users WHERE role = 'owner' LIMIT 1"
  );
  if (!existingOwner) {
    let candidate = await queryOne(
      "SELECT id, email FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1"
    );
    if (!candidate) {
      candidate = await queryOne(
        "SELECT id, email FROM users ORDER BY id ASC LIMIT 1"
      );
    }
    if (candidate) {
      await query("UPDATE users SET role = 'owner' WHERE id = ?", [candidate.id]);
      console.log(`Promoted first user (#${candidate.id} ${candidate.email}) to owner.`);
    }
  }

  await pool.end();
  console.log("Done.");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});