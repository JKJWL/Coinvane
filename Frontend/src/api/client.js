// SPDX-License-Identifier: AGPL-3.0-or-later
import { todayLocal } from "../utils/format.js";
const API_URL = import.meta.env.VITE_API_URL || "/api";

let authToken = localStorage.getItem("coinvane_token");

// Joint-account context: which user's data are we viewing? null = the
// signed-in user's own instance. Persisted in localStorage so context
// survives reloads. Every request that carries a value !== null sends
// X-Context-User-Id, which the backend validates against the actor's
// share list.
const CTX_KEY = "coinvane_context_user_id";
let contextUserId = (() => {
  const v = localStorage.getItem(CTX_KEY);
  const n = v == null ? null : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
})();

export function setToken(t) {
  authToken = t;
  if (t) localStorage.setItem("coinvane_token", t);
  else {
    localStorage.removeItem("coinvane_token");
    // Also drop any joint-context selection so a fresh sign-in
    // starts on the actor's own instance.
    localStorage.removeItem(CTX_KEY);
    contextUserId = null;
  }
}

export function getToken() { return authToken; }

export function setContextUserId(id) {
  contextUserId = id == null ? null : Number(id);
  if (contextUserId == null || !Number.isFinite(contextUserId) || contextUserId <= 0) {
    contextUserId = null;
    localStorage.removeItem(CTX_KEY);
  } else {
    localStorage.setItem(CTX_KEY, String(contextUserId));
  }
}

export function getContextUserId() { return contextUserId; }

async function request(method, path, body, opts = {}) {
  const headers = {};
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  // Joint-account context header — sent whenever the user has switched
  // to viewing another owner's instance. Backend validates that the
  // actor has an active share for the given user_id.
  if (contextUserId != null && !opts.publicEndpoint) {
    headers["X-Context-User-Id"] = String(contextUserId);
  }
  // Only declare a JSON body when we actually have one — otherwise Fastify's
  // body parser sees Content-Type: application/json with an empty body and
  // rejects with 400 (FST_ERR_CTP_EMPTY_JSON_BODY). Affects POST endpoints
  // that take no payload, like /plaid/sync and /notifications/read-all.
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  // Public endpoints (one-time-link request/verify, public-config) can
  // return 401/403/410 as legitimate business responses — bad token,
  // expired link, not authorized. Suppressing the auto-reload lets the
  // caller surface those as inline errors instead of bouncing the page.
  if (res.status === 401 && !opts.publicEndpoint) {
    setToken(null);
    window.location.reload();
    throw new Error("Unauthorized");
  }
  // Joint-context loss recovery: if we sent an X-Context-User-Id
  // for a share that was just revoked, the server returns 403 and
  // we drop the local selection + reload back to the actor's own
  // instance (or, for guest-only users with no shares left, the
  // sign-in screen because there's nothing to view).
  if (res.status === 403 && contextUserId != null && !opts.publicEndpoint) {
    try {
      const peek = await res.clone().json();
      if (peek?.error && /context/i.test(peek.error)) {
        setContextUserId(null);
        window.location.replace("/");
        throw new Error(peek.error);
      }
    } catch { /* fall through */ }
  }
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error || res.statusText);
  return data;
}

export const api = {
  // auth — Google SSO, Microsoft SSO, and one-time email link
  googleLogin: (id_token) => request("POST", "/auth/google", { id_token }),
  microsoftLogin: (id_token) => request("POST", "/auth/microsoft", { id_token }),
  publicConfig: () => request("GET", "/auth/public-config", undefined, { publicEndpoint: true }),
  // Dev sign-in shortcut — only works when the server has DEV_LOGIN_EMAIL
  // set AND APP_URL is a localhost URL (backend 404s otherwise). Safe
  // to call unconditionally; the frontend gates the button on
  // publicConfig.devSignInEnabled so this is only reached when enabled.
  devSignIn: () => request("POST", "/auth/dev-signin", {}, { publicEndpoint: true }),
  requestOneTimeLink: (email) => request("POST", "/auth/one-time-link/request", { email }, { publicEndpoint: true }),
  verifyOneTimeLink: (token) => request("POST", "/auth/one-time-link/verify", { token }, { publicEndpoint: true }),
  oneTimeLinkHandoff: (code) => request("POST", "/auth/one-time-link/handoff", { code }, { publicEndpoint: true }),
  me: () => request("GET", "/auth/me"),
  updateMe: (data) => request("PATCH", "/auth/me", data),
  sendTestEmail: () => request("POST", "/auth/me/test-email"),
  sendTestPush: (subscriptionId) =>
    request("POST", "/auth/me/test-push", subscriptionId ? { subscriptionId } : {}),
  // Nuke every user_id-scoped row, revoke every Plaid item, unlink
  // attachments on disk. The user row stays so sign-in still works.
  clearMyData: (confirm) => request("POST", "/auth/me/clear-data", { confirm }),
  // Backup — full data export as a .cvn file. Bypasses request()
  // because the response is a binary ZIP stream, not JSON. Passphrase
  // is optional; empty/null means plaintext.
  exportCvn: async (passphrase) => {
    const res = await fetch(`${API_URL}/backup/export`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ passphrase: passphrase || null }),
    });
    if (res.status === 401) { setToken(null); window.location.reload(); throw new Error("Unauthorized"); }
    if (!res.ok) {
      // Try to read the body as text for a useful error message
      let msg = res.statusText;
      try { const t = await res.text(); if (t) msg = t; } catch { /* ok */ }
      throw new Error(msg || "Export failed");
    }
    const cd = res.headers.get("content-disposition") || "";
    const m = /filename="?([^"]+)"?/i.exec(cd);
    const filename = m?.[1] || `coinvane-${todayLocal()}.cvn`;
    const blob = await res.blob();
    // Trigger browser download without leaving the page.
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { filename, bytes: blob.size };
  },
  // .cvn import — two-step: preview validates + returns stats, then
  // import actually inserts. Both use multipart because the file is
  // binary. Passphrase is a separate form field so it isn't part of
  // the file byte stream.
  previewCvnImport: async (file, passphrase) => {
    const fd = new FormData();
    fd.append("file", file);
    if (passphrase) fd.append("passphrase", passphrase);
    const res = await fetch(`${API_URL}/backup/import/preview`, {
      method: "POST",
      headers: { Authorization: `Bearer ${authToken}` },
      body: fd,
    });
    if (res.status === 401) { setToken(null); window.location.reload(); throw new Error("Unauthorized"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || res.statusText);
    return data;
  },
  importCvn: async (file, passphrase) => {
    const fd = new FormData();
    fd.append("file", file);
    if (passphrase) fd.append("passphrase", passphrase);
    const res = await fetch(`${API_URL}/backup/import`, {
      method: "POST",
      headers: { Authorization: `Bearer ${authToken}` },
      body: fd,
    });
    if (res.status === 401) { setToken(null); window.location.reload(); throw new Error("Unauthorized"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || res.statusText);
    return data;
  },
  // Web Push (D10)
  getVapidPublicKey: () => request("GET", "/auth/push/vapid-public-key"),
  registerPushSubscription: (sub) => request("POST", "/auth/me/push-subscriptions", sub),
  deletePushSubscription: (endpoint) =>
    request("DELETE", `/auth/me/push-subscriptions?endpoint=${encodeURIComponent(endpoint)}`),
  deletePushSubscriptionById: (id) =>
    request("DELETE", `/auth/me/push-subscriptions/${encodeURIComponent(id)}`),
  listPushSubscriptions: () => request("GET", "/auth/me/push-subscriptions"),
  // WebAuthn biometric app-lock (D12)
  webauthnRegisterOptions: () => request("POST", "/auth/webauthn/register-options", {}),
  webauthnRegister: (body) => request("POST", "/auth/webauthn/register", body),
  webauthnAuthOptions: () => request("POST", "/auth/webauthn/auth-options", {}),
  webauthnVerify: (body) => request("POST", "/auth/webauthn/verify", body),
  webauthnListCredentials: () => request("GET", "/auth/webauthn/credentials"),
  webauthnDeleteCredential: (id) => request("DELETE", `/auth/webauthn/credentials/${id}`),
  webauthnSetLockEnabled: (enabled) => request("PATCH", "/auth/webauthn/lock-enabled", { enabled }),

  // admin
  listUsers: () => request("GET", "/auth/users"),
  deleteUser: (id) => request("DELETE", `/auth/users/${id}`),
  updateUserRole: (id, role) => request("PATCH", `/auth/users/${id}/role`, { role }),
  sendUserTestEmail: (id) => request("POST", `/auth/users/${id}/test-email`),
  sendUserTestPush: (id) => request("POST", `/auth/users/${id}/test-push`),

  // accounts
  getAccounts: () => request("GET", "/accounts"),
  createAccount: (data) => request("POST", "/accounts", data),
  updateAccount: (id, data) => request("PATCH", `/accounts/${id}`, data),
  deleteAccount: (id) => request("DELETE", `/accounts/${id}`),
  getAccountSummary: () => request("GET", "/accounts/summary"),
  getNetWorthHistory: (range = "mtd") => request("GET", `/accounts/networth-history?range=${encodeURIComponent(range)}`),

  // transactions
  getTransactions: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/transactions${q ? "?" + q : ""}`);
  },
  createTransaction: (data) => request("POST", "/transactions", data),
  updateTransaction: (id, data) => request("PATCH", `/transactions/${id}`, data),
  // scope: undefined (default, single row) | "chain" (whole recurring
  // series). The backend returns { ok, deleted, chain } so the caller
  // can show "Deleted 13 scheduled occurrences" when needed.
  deleteTransaction: (id, opts = {}) => {
    const qs = opts.scope ? `?scope=${encodeURIComponent(opts.scope)}` : "";
    return request("DELETE", `/transactions/${id}${qs}`);
  },
  voidTransaction: (id) => request("POST", `/transactions/${id}/void`),
  unvoidTransaction: (id) => request("POST", `/transactions/${id}/unvoid`),
  payeeHint: (merchant) => request("GET", `/transactions/payee-hint?merchant=${encodeURIComponent(merchant)}`),
  listSavedViews: () => request("GET", "/transactions/saved-views"),
  createSavedView: (name, config) => request("POST", "/transactions/saved-views", { name, config }),
  deleteSavedView: (id) => request("DELETE", `/transactions/saved-views/${id}`),
  listSplitTemplates: () => request("GET", "/transactions/split-templates"),
  createSplitTemplate: (data) => request("POST", "/transactions/split-templates", data),
  deleteSplitTemplate: (id) => request("DELETE", `/transactions/split-templates/${id}`),
  savePaystub: (id, paystub) => request("PUT", `/transactions/${id}/paystub`, { paystub }),
  // Scheduled transactions
  getScheduledTransactions: () => request("GET", "/transactions/scheduled"),
  createScheduledTransaction: (data) => request("POST", "/transactions/scheduled", data),
  setTransactionScheduled: (id, is_scheduled) =>
    request("PATCH", `/transactions/${id}/scheduled`, { is_scheduled }),
  // Manual override: force a transaction's classification. classification is
  // one of "income" | "expense" | "transfer".
  classifyTransaction: (id, classification) =>
    request("PATCH", `/transactions/${id}/classify`, { classification }),
  // Manual split. body: { splits: [{ category, amount, note? }, ...] }
  transferBetweenAccounts: (data) => request("POST", "/transactions/transfer", data),
  splitTransaction: (id, splits) =>
    request("POST", `/transactions/${id}/split`, { splits }),
  // Receipt attachments. Upload uses multipart (bespoke — request() only
  // does JSON). Download returns a signed same-origin URL string.
  uploadAttachment: async (id, file) => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`${API_URL}/transactions/${id}/attachment`, {
      method: "POST",
      headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
      body: fd,
    });
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("application/json") ? await res.json() : await res.text();
    if (!res.ok) throw new Error(data?.error || res.statusText);
    return data;
  },
  // Fetches the receipt as a blob (authed) and returns an object URL the
  // browser can drop into <img src>. Caller is responsible for
  // URL.revokeObjectURL when the image is no longer displayed.
  fetchAttachment: async (id) => {
    const res = await fetch(`${API_URL}/transactions/${id}/attachment`, {
      headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
    });
    if (!res.ok) throw new Error("failed to load attachment");
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },
  deleteAttachment: (id) => request("DELETE", `/transactions/${id}/attachment`),

  // ── Loans (debt-payoff tracking) ────────────────────────────────
  listLoans:  () => request("GET", "/loans"),
  createLoan: (data) => request("POST", "/loans", data),
  updateLoan: (id, data) => request("PATCH", `/loans/${id}`, data),
  deleteLoan: (id) => request("DELETE", `/loans/${id}`),
  recordLoanPayment: (id, amount, opts = {}) =>
    request("POST", `/loans/${id}/payment`, {
      amount,
      account_id: opts.accountId || undefined,
      date: opts.date || undefined,
    }),

  // ── Bills (recurring outgoing obligations) ─────────────────────
  listBills: (historyCount = 0) =>
    request("GET", `/bills${historyCount ? "?historyCount=" + historyCount : ""}`),
  createBill: (data) => request("POST", "/bills", data),
  updateBill: (id, data) => request("PATCH", `/bills/${id}`, data),
  deleteBill: (id) => request("DELETE", `/bills/${id}`),
  markBillPaid: (id, amount) => request("POST", `/bills/${id}/mark-paid`, { amount }),
  markBillUnpaid: (id) => request("POST", `/bills/${id}/mark-unpaid`),
  skipBillCycle: (id) => request("POST", `/bills/${id}/skip`),
  refreshBillCycles: () => request("POST", "/bills/refresh-cycles"),

  // ── Reconciliations (Quicken-style statement match) ────────────
  listReconciliations: () => request("GET", "/reconciliations"),
  startReconciliation: (data) => request("POST", "/reconciliations", data),
  getReconciliation: (id) => request("GET", `/reconciliations/${id}`),
  toggleReconciliationTxn: (id, transaction_id, cleared) =>
    request("POST", `/reconciliations/${id}/toggle`, { transaction_id, cleared }),
  finalizeReconciliation: (id) =>
    request("POST", `/reconciliations/${id}/finalize`),
  deleteReconciliation: (id) =>
    request("DELETE", `/reconciliations/${id}`),

  // ── Tax (year-end IRS Schedule rollup) ─────────────────────────
  getTaxSchedules: () => request("GET", "/tax/schedules"),
  getTaxSummary: (year) =>
    request("GET", `/tax/summary${year ? "?year=" + year : ""}`),

  // ── Custom reports (pivot builder + saved bookmarks) ───────────
  runReport: (config) => request("POST", "/reports/query", config),
  listSavedReports: () => request("GET", "/reports/saved"),
  saveReport: (name, config) => request("POST", "/reports/saved", { name, config }),
  deleteSavedReport: (id) => request("DELETE", `/reports/saved/${id}`),

  // ── Assets (vehicles / valuables + depreciation) ───────────────
  listAssets: () => request("GET", "/assets"),
  getAssetSummary: () => request("GET", "/assets/summary"),
  createAsset: (data) => request("POST", "/assets", data),
  updateAsset: (id, data) => request("PATCH", `/assets/${id}`, data),
  refreshAssetValue: (id) => request("POST", `/assets/${id}/refresh`),
  deleteAsset: (id) => request("DELETE", `/assets/${id}`),
  listAssetDamage: (id) => request("GET", `/assets/${id}/damage`),
  logAssetDamage: (id, data) => request("POST", `/assets/${id}/damage`, data),
  deleteAssetDamage: (eventId) => request("DELETE", `/assets/damage/${eventId}`),
  listEligibleAssetLoans: () => request("GET", "/assets/eligible-loans"),

  // ── Automations (per-user rule engine) ─────────────────────────
  getAutomationVocab:   () => request("GET",    "/automations/vocab"),
  listAutomations:      () => request("GET",    "/automations"),
  createAutomation:  (d) => request("POST",   "/automations", d),
  updateAutomation:  (id, d) => request("PATCH",  `/automations/${id}`, d),
  deleteAutomation:  (id) => request("DELETE", `/automations/${id}`),
  reorderAutomations:(ids) => request("POST",   "/automations/reorder", { ids }),
  getAutomationHistory: () => request("GET",    "/automations/history"),
  acknowledgeAutomationHistory: (id) =>
    request("POST", `/automations/history/${id}/acknowledge`),
  acknowledgeAllAutomationErrors: () =>
    request("POST", "/automations/history/acknowledge-all"),
  getByCategory: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/transactions/by-category${q ? "?" + q : ""}`);
  },
  getCashflow: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/transactions/cashflow${q ? "?" + q : ""}`);
  },

  // budgets / goals / notes / categories
  getBudgets: () => request("GET", "/budgets"),
  createBudget: (data) => request("POST", "/budgets", data),
  updateBudget: (id, data) => request("PATCH", `/budgets/${id}`, data),
  deleteBudget: (id) => request("DELETE", `/budgets/${id}`),
  reorderBudgets: (ids) => request("POST", "/budgets/reorder", { ids }),
  getBudgetTrackers: () => request("GET", "/budgets/trackers"),
  getBudgetSuggestions: () => request("GET", "/budgets/suggestions"),
  getBudgetTransactions: (id, params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/budgets/${id}/transactions${q ? "?" + q : ""}`);
  },
  getBudgetHistory: (count = 6) => request("GET", `/budgets/history?count=${count}`),
  updateTrackerSettings: (data) => request("PATCH", "/budgets/tracker-settings", data),

  getGoals: () => request("GET", "/goals"),
  createGoal: (data) => request("POST", "/goals", data),
  updateGoal: (id, data) => request("PATCH", `/goals/${id}`, data),
  contributeGoal: (id, amount) => request("POST", `/goals/${id}/contribute`, { amount }),
  deleteGoal: (id) => request("DELETE", `/goals/${id}`),

  // Merchant rule + bulk recategorize (Feature 3)
  recategorizeMerchant: (merchant, category) =>
    request("POST", "/transactions/recategorize-merchant", { merchant, category }),
  // Merchant-scoped type override. `type` = "income" | "expense" |
  // "transfer" | null (null clears the rule).
  reclassifyMerchant: (merchant, type) =>
    request("POST", "/transactions/reclassify-merchant", { merchant, type }),
  getMerchantRules: () => request("GET", "/transactions/merchant-rules"),
  updateMerchantRule: (id, data) => request("PATCH", `/transactions/merchant-rules/${id}`, data),
  deleteMerchantRule: (id) => request("DELETE", `/transactions/merchant-rules/${id}`),

  getNotes: () => request("GET", "/notes"),
  createNote: (data) => request("POST", "/notes", data),
  updateNote: (id, data) => request("PATCH", `/notes/${id}`, data),
  deleteNote: (id) => request("DELETE", `/notes/${id}`),

  getCategories: () => request("GET", "/categories"),
  createCategory: (data) => request("POST", "/categories", data),
  updateCategory: (id, data) => request("PATCH", `/categories/${id}`, data),
  deleteCategory: (id) => request("DELETE", `/categories/${id}`),

  // notifications
  getNotifications: () => request("GET", "/notifications"),
  markNotificationRead: (id) => request("POST", `/notifications/${id}/read`),
  markAllNotificationsRead: () => request("POST", "/notifications/read-all"),
  deleteNotification: (id) => request("DELETE", `/notifications/${id}`),
  getUnreadCount: () => request("GET", "/notifications/unread-count"),

  // investments
  getHoldings: () => request("GET", "/investments/holdings"),
  getInvestmentSummary: () => request("GET", "/investments/summary"),
  // Lot tracking (per-security cost basis + realized gains)
  getSecurityLots: (securityId) => request("GET", `/investments/lots/${securityId}`),
  addLot: (securityId, data) => request("POST", `/investments/lots/${securityId}`, data),
  updateLot: (lotId, data) => request("PATCH", `/investments/lots/${lotId}`, data),
  deleteLot: (lotId) => request("DELETE", `/investments/lots/${lotId}`),
  addDisposal: (data) => request("POST", "/investments/disposals", data),
  deleteDisposal: (id) => request("DELETE", `/investments/disposals/${id}`),

  // plaid
  createLinkToken: (data = {}) => request("POST", "/plaid/link-token", data),
  exchangePublicToken: (public_token, metadata) =>
    request("POST", "/plaid/exchange", { public_token, metadata }),
  listPlaidItems: () => request("GET", "/plaid/items"),
  deletePlaidItem: (id) => request("DELETE", `/plaid/items/${id}`),
  syncPlaid: () => request("POST", "/plaid/sync"),
  mergeManualIntoPlaid: (manualAccountId, plaidAccountId) =>
    request("POST", "/plaid/merge-manual", { manualAccountId, plaidAccountId }),

  // merchant rules — danger zone
  clearMerchantRules: () => request("DELETE", "/transactions/merchant-rules"),

  // CSV / PDF — non-JSON download endpoints
  exportTransactionsCSV: () => downloadAuthed("/transactions/export.csv", "coinvane-transactions.csv"),
  importTransactionsCSV: (csv) => request("POST", "/transactions/import.csv", { csv }),
  importQuicken: (content, opts = {}) =>
    request("POST", "/transactions/import/quicken", {
      content,
      account_id: opts.accountId || null,
      account_mapping: opts.accountMapping || undefined,
      preview_only: opts.previewOnly ? "1" : undefined,
      allow_duplicates: opts.allowDuplicates ? "1" : undefined,
    }),
  // Binary .mny path: base64 the raw bytes because JSON can't carry them
  // without corruption. Server dispatches to parseMny when content_b64
  // is set instead of content. Optional password is forwarded to
  // sunriise when the file is password-protected.
  importMny: (contentB64, opts = {}) =>
    request("POST", "/transactions/import/quicken", {
      content_b64: contentB64,
      account_id: opts.accountId || null,
      account_mapping: opts.accountMapping || undefined,
      preview_only: opts.previewOnly ? "1" : undefined,
      allow_duplicates: opts.allowDuplicates ? "1" : undefined,
      mny_password: opts.password || undefined,
    }),
  exportRegisterPDF: (params = {}) => {
    const q = new URLSearchParams(
      Object.fromEntries(Object.entries(params).filter(([, v]) => v))
    ).toString();
    return downloadAuthed(`/export/register.pdf${q ? "?" + q : ""}`, "coinvane-register.pdf");
  },
  exportAmortizationPDF: (loanId) =>
    downloadAuthed(`/export/amortization.pdf?loan_id=${encodeURIComponent(loanId)}`,
                   `coinvane-amort-${loanId}.pdf`),
  exportFullPDF: () => downloadAuthed("/export/full.pdf", "coinvane-export.pdf"),
  exportMonthlyPDF: (month) =>
    downloadAuthed(`/export/monthly.pdf${month ? "?month=" + encodeURIComponent(month) : ""}`,
                   `coinvane-monthly-${month || "current"}.pdf`),
  exportCategoryYoyPDF: (year) =>
    downloadAuthed(`/export/category-yoy.pdf${year ? "?year=" + encodeURIComponent(year) : ""}`,
                   `coinvane-yoy-${year || "current"}.pdf`),
  exportBudgetsPDF: () => downloadAuthed("/export/budgets.pdf", "coinvane-budgets.pdf"),
  exportBillsLoansPDF: () => downloadAuthed("/export/bills-loans.pdf", "coinvane-bills-loans.pdf"),
  exportTaxSummaryPDF: (year) =>
    downloadAuthed(`/export/tax-summary.pdf${year ? "?year=" + encodeURIComponent(year) : ""}`,
                   `coinvane-tax-summary-${year || "current"}.pdf`),

  // admin
  adminInfo: () => request("GET", "/admin/info"),
  adminGetSyncInterval: () => request("GET", "/admin/sync-interval"),
  adminSetSyncInterval: (minutes) => request("PATCH", "/admin/sync-interval", { minutes }),
  adminGetAllowlist: () => request("GET", "/admin/allowlist"),
  adminSetAllowlist: (emails) => request("PUT", "/admin/allowlist", { emails }),
  adminGetAudit: () => request("GET", "/admin/audit"),
  adminCleanupNotifications: (days) => request("POST", "/admin/cleanup-notifications", { days }),
  // Broadcast banner (D4). List is admin-authored history; me/broadcasts is
  // the per-user active feed everyone reads.
  adminListBroadcasts: () => request("GET", "/admin/broadcasts"),
  adminCreateBroadcast: (data) => request("POST", "/admin/broadcasts", data),
  adminUpdateBroadcast: (id, data) => request("PATCH", `/admin/broadcasts/${id}`, data),
  adminArchiveBroadcast: (id) => request("DELETE", `/admin/broadcasts/${id}`),
  myBroadcasts: () => request("GET", "/auth/me/broadcasts"),
  // Plaid account counts (D5). Investment/cash/credit split so admins can
  // model per-item Plaid product cost.
  adminPlaidAccountCounts: () => request("GET", "/admin/plaid-account-counts"),

  // ── Joint accounts (household sharing) ────────────────────────
  // Owner-side: toggle the feature, invite by email, list shares +
  // invitations + audit, revoke, change permissions. Guest-side:
  // list contexts and accept an invitation from the URL fragment.
  jointToggle: (enabled) => request("POST", "/joint/toggle", { enabled }),
  jointListShares: () => request("GET", "/joint/shares"),
  jointInvite: (email, permissions = "editor") =>
    request("POST", "/joint/invite", { email, permissions }),
  jointUpdatePermissions: (shareId, permissions) =>
    request("PATCH", `/joint/shares/${shareId}`, { permissions }),
  jointRevokeShare: (shareId) => request("DELETE", `/joint/shares/${shareId}`),
  jointRevokeInvitation: (invitationId) =>
    request("DELETE", `/joint/invitations/${invitationId}`),
  jointAccept: (token) => request("POST", "/joint/accept", { token }),
  jointListContexts: () => request("GET", "/joint/contexts"),
};

// Authed file-download helper. fetch() with Authorization → blob → save.
// Used for CSV / PDF endpoints that return non-JSON payloads.
async function downloadAuthed(path, filename) {
  const res = await fetch(`${API_URL}${path}`, {
    headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
  });
  if (!res.ok) {
    const ct = res.headers.get("content-type") || "";
    const err = ct.includes("application/json")
      ? (await res.json())?.error || res.statusText
      : res.statusText;
    throw new Error(err);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return { ok: true };
}