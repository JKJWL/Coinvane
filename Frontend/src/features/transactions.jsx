// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Transactions feature — TransactionsTab + every sheet it owns and
// every helper it needs. Extracted verbatim from App.jsx; prop
// signatures unchanged; refreshers (narrow + refreshAll) wired exactly
// as they were in App.jsx.
//
// What lives here (in source order below):
//   TransferSheet        — one action moves money between two of the
//                          user's own accounts; pairs the rows atomically.
//   TransactionsTab      — the main register. Owns the detail sheet,
//                          split sheet (inline), attachment upload,
//                          saved views, merchant rules, flag colors,
//                          void toggle, classification override,
//                          Quicken-style check number, bulk actions,
//                          and the Feature 1 expand-transactions panel.
//                          Big (~1,600 lines) but self-contained: no
//                          Reorder.Group, no framer-motion load-bearing
//                          patterns beyond ordinary Sheet / motion.div.
//   DetailRow            — key/value row used inside the TransactionsTab
//                          detail sheet.
//   Paystub consts +
//   emptyPaystub() +
//   normalizePaystub() +
//   sumRows()            — pure helpers for the paystub editor.
//                          Section row shapes documented inline.
//   PaystubSheet         — paystub editor attached to any positive-
//                          amount transaction. Opaque JSON payload
//                          server-side; sections render via PaystubSection.
//   PaystubSection       — ONE section of the paystub editor
//                          (Earnings / Pre-Tax / Taxes / Post-Tax /
//                          Deposits). Defined at MODULE scope (not
//                          inline inside PaystubSheet) because inline
//                          component definitions re-mount their subtree
//                          on every parent render — kills input focus
//                          on every keystroke in the amount field.
//                          Same reason NotifRow lives at module scope
//                          in features/settings.jsx.
//   ScheduleSheet        — "Schedule this as a recurring transaction"
//                          form; cadence + next-run + copy-from flags.
//
// Public export: TransactionsTab (sole external consumer: Shell).
// Everything else stays internal to this file.

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Receipt, Target, FileText, Settings, Search, X, ArrowUpRight,
  Repeat, Briefcase, Check, Trash2, Calendar, Plus, Pencil, Sparkles,
  Image as ImageIcon, Split, Upload, Printer,
} from "lucide-react";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import { useToast, ConfirmDialog } from "../components/overlays.jsx";
import { fmt, todayLocal, parseLocalDate } from "../utils/format.js";
import { CAT_ICONS, CAT_COLORS } from "../constants/categories.js";
import { Toggle } from "../components/primitives.jsx";
import { Sheet } from "../components/Sheet.jsx";
import {
  PendingPill, TransferPill, ScheduledPill,
  ReceiptMarker, AutomationErrorPill,
} from "../components/pills.jsx";

// ─── Transactions Tab ─────────────────────────────────────────────────────────
// ─── Transfer Sheet ───────────────────────────────────────────────────────────
// One action moves money between two of the user's own accounts. Creates
// paired transactions atomically on the server. Manual account balances
// are updated by the API; Plaid-linked ones are untouched.
function TransferSheet({ open, onClose, accounts, theme, darkMode, toast, onSaved }) {
  const [form, setForm] = useState(() => ({
    from_account_id: "", to_account_id: "", amount: "",
    date: todayLocal(), note: "",
  }));
  const [saving, setSaving] = useState(false);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  useEffect(() => {
    if (!open) return;
    setForm({
      from_account_id: "", to_account_id: "", amount: "",
      date: todayLocal(), note: "",
    });
  }, [open]);
  const save = async () => {
    if (!form.from_account_id || !form.to_account_id) { toast?.("Pick both accounts", "error"); return; }
    if (form.from_account_id === form.to_account_id) { toast?.("From and To must differ", "error"); return; }
    const amt = Number(form.amount);
    if (!(amt > 0)) { toast?.("Positive amount required", "error"); return; }
    setSaving(true);
    try {
      await api.transferBetweenAccounts({
        from_account_id: Number(form.from_account_id),
        to_account_id: Number(form.to_account_id),
        amount: amt,
        date: form.date,
        note: form.note.trim() || undefined,
      });
      toast?.(`Transferred ${fmt(amt)}`, "success");
      onSaved?.();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Transfer between accounts" theme={theme}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>From</label>
            <select value={form.from_account_id}
              onChange={e => setForm({ ...form, from_account_id: e.target.value })} className={inputCls}>
              <option value="">— pick —</option>
              {accounts.map(a => (
                <option key={a.id} value={a.id}>{a.name}{a.institution ? ` · ${a.institution}` : ""}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>To</label>
            <select value={form.to_account_id}
              onChange={e => setForm({ ...form, to_account_id: e.target.value })} className={inputCls}>
              <option value="">— pick —</option>
              {accounts.map(a => (
                <option key={a.id} value={a.id}>{a.name}{a.institution ? ` · ${a.institution}` : ""}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Amount</label>
            <input type="number" step="0.01" min="0" value={form.amount}
              onChange={e => setForm({ ...form, amount: e.target.value })}
              placeholder="0.00" className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Date</label>
            <input type="date" value={form.date}
              onChange={e => setForm({ ...form, date: e.target.value })} className={inputCls} />
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Note (optional)</label>
          <input value={form.note} onChange={e => setForm({ ...form, note: e.target.value })}
            placeholder="e.g. Rent · quarterly savings top-up" className={inputCls} />
        </div>
        <div className={`text-[11px] ${theme.textSubtle}`}>
          Creates two paired transactions marked <em>Transfer</em>. Both drop out of income / cashflow / by-category totals. Manual account balances shift automatically; Plaid-linked ones stay pinned to the bank's value.
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>Cancel</button>
          <button type="button" onClick={save} disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {saving ? "Transferring…" : "Transfer"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function TransactionsTab({ theme, darkMode, toast }) {
  // Transaction mutations in this tab ripple through: transactions
  // (the row), accounts (manual-balance auto-adjust), summary (net
  // worth), cashflow + byCategory (aggregates), budgets (spent) +
  // trackers (income/credit/zero-based). That's 9 endpoints vs
  // refreshAll's 15 — ~40% savings per mutation while remaining
  // correct for every mutation shape. The compound helper below
  // chains them so call sites stay one-line.
  const {
    transactions, accounts, categories, budgets,
    refreshTransactions, refreshAccounts, refreshSummary,
    refreshAggregates, refreshBudgets,
  } = useData();
  const refreshTxnMutation = useCallback(() => {
    refreshTransactions();
    refreshAccounts();
    refreshSummary();
    refreshAggregates();
    refreshBudgets();
  }, [refreshTransactions, refreshAccounts, refreshSummary, refreshAggregates, refreshBudgets]);
  const [search, setSearch] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [catFilter, setCatFilter] = useState("");      // category filter
  const [acctFilter, setAcctFilter] = useState("all"); // account filter (id | "all")
  const [sort, setSort] = useState("date_desc");       // sort key
  const [clearedFilter, setClearedFilter] = useState("all"); // "all"|"cleared"|"uncleared"|"reconciled"
  const [flagFilter, setFlagFilter] = useState("");    // "" | colour
  const [savedViews, setSavedViews] = useState([]);
  const [showSaveViewSheet, setShowSaveViewSheet] = useState(false);
  const [newViewName, setNewViewName] = useState("");

  useEffect(() => {
    api.listSavedViews().then(setSavedViews).catch(() => setSavedViews([]));
  }, []);

  // Keyboard shortcut hook — Shell fires 'coinvane:new-txn' on `n` press.
  useEffect(() => {
    const open = () => setShowAdd(true);
    window.addEventListener("coinvane:new-txn", open);
    return () => window.removeEventListener("coinvane:new-txn", open);
  }, []);
  // Cash / Credit pill — splits the entire list by account type. Defaults to
  // "cash" every time the tab is mounted (non-persistent by design).
  const [side, setSide] = useState("cash");            // "cash" | "credit"

  // Set of credit account ids for fast classification of each transaction.
  // Manual transactions (accountId null) are treated as cash-side.
  const creditAccountIds = useMemo(
    () => new Set(accounts.filter(a => a.type === "credit").map(a => a.id)),
    [accounts]
  );
  const isCreditTxn = (t) => creditAccountIds.has(t.accountId);
  // Reset the account filter when the user flips sides so a stale id from the
  // other side doesn't silently hide everything.
  useEffect(() => { setAcctFilter("all"); }, [side]);
  const [detail, setDetail] = useState(null);
  // When true, the classify buttons in the detail sheet write a
  // merchant-scoped rule (forced_type) instead of a per-row override.
  const [applyToMerchant, setApplyToMerchant] = useState(false);
  useEffect(() => { setApplyToMerchant(false); }, [detail?.id]);
  const [deleting, setDeleting] = useState(false);
  // Manual split editor state — array of {category, amount} rows shown
  // inside the detail sheet's Split panel. When null the panel is closed.
  const [splitDraft, setSplitDraft] = useState(null);
  const [splitSaving, setSplitSaving] = useState(false);
  const [splitTemplates, setSplitTemplates] = useState([]);
  useEffect(() => {
    api.listSplitTemplates().then(setSplitTemplates).catch(() => setSplitTemplates([]));
  }, []);
  // Receipt state per open detail sheet: {url, loading, error, uploading}.
  // Object URL is created on-demand and revoked when the sheet closes.
  const [receiptState, setReceiptState] = useState({
    url: null, loading: false, error: null, uploading: false,
  });
  const receiptFileRef = useRef(null);

  // Load / revoke the receipt object URL as detail sheet opens & closes.
  // Runs whenever `detail?.id` changes; guards against setState after
  // close by capturing the id and comparing before commit.
  useEffect(() => {
    if (!detail?.id || !detail?.hasAttachment) return;
    let alive = true;
    setReceiptState(s => ({ ...s, loading: true, error: null }));
    (async () => {
      try {
        const url = await api.fetchAttachment(detail.id);
        if (!alive) { URL.revokeObjectURL(url); return; }
        setReceiptState({ url, loading: false, error: null, uploading: false });
      } catch (e) {
        if (!alive) return;
        setReceiptState({ url: null, loading: false, error: e.message || "load failed", uploading: false });
      }
    })();
    return () => { alive = false; };
  }, [detail?.id, detail?.hasAttachment]);
  // Category-edit flow: 'pick' = pick new category, 'scope' = ask just-this/all-future
  const [catEdit, setCatEdit] = useState(null); // { stage, newCategory }
  // Paystub editor sheet — open when set, holds the transaction being edited.
  // Saved via api.savePaystub, then refreshTxnMutation picks up the new
  // blob for the detail sheet's summary render.
  const [paystubEdit, setPaystubEdit] = useState(null);
  // Scheduled transactions — separate list from the main table. Loaded on
  // mount + refreshed whenever we mutate one; sync-time adoptions arrive
  // via Shell's periodic refreshAll (header sync + sync-on-open).
  const [scheduled, setScheduled] = useState([]);
  const [showScheduleForm, setShowScheduleForm] = useState(false);
  // Copy-and-schedule flow: seed the schedule form from an existing txn.
  const [copyFrom, setCopyFrom] = useState(null);
  const today = todayLocal();
  const [form, setForm] = useState({
    date: today, merchant: "", amount: "", category: "Other",
    account_id: "", note: "", sign: "out", check_number: "",
  });
  const [adding, setAdding] = useState(false);
  const [payeeHintApplied, setPayeeHintApplied] = useState(null);

  const loadScheduled = useCallback(async () => {
    try { setScheduled(await api.getScheduledTransactions()); }
    catch { /* non-fatal */ }
  }, []);
  useEffect(() => { loadScheduled(); }, [loadScheduled, transactions]);

  // Recurring scheduled rows prompt the chain-vs-single choice via a
  // themed modal (state below); everything else uses the plain
  // window.confirm. chainCount is stamped by the collapsed /scheduled
  // endpoint — > 1 means this row is the head of a recurring chain.
  const [chainDeleteOpen, setChainDeleteOpen] = useState(false);
  const deleteTransaction = async () => {
    if (!detail) return;
    if (detail.isScheduled && detail.chainCount > 1) {
      setChainDeleteOpen(true);
      return;
    }
    if (!window.confirm(`Delete "${detail.merchant}" for ${fmt(Math.abs(Number(detail.amount)))}?`)) return;
    setDeleting(true);
    try {
      await api.deleteTransaction(detail.id);
      toast?.("Transaction deleted", "success");
      setDetail(null);
      refreshTxnMutation();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setDeleting(false); }
  };

  // Separate handler for the two chain-delete buttons. scope: "one" |
  // "chain". "one" removes just the next upcoming occurrence; the next
  // cron tick (or the inline ensureRecurringOccurrences call on the
  // backend) will re-fill the horizon so the chain keeps running.
  // "chain" removes every scheduled row in the recurring series —
  // backend walks recurring_parent_id both directions.
  const doChainDelete = async (scope) => {
    if (!detail) return;
    setDeleting(true);
    try {
      const res = await api.deleteTransaction(detail.id, scope === "chain" ? { scope: "chain" } : {});
      const n = Number(res?.deleted) || 0;
      toast?.(
        scope === "chain"
          ? `Deleted the whole series (${n} occurrence${n === 1 ? "" : "s"})`
          : "Deleted just this occurrence",
        "success"
      );
      setChainDeleteOpen(false);
      setDetail(null);
      refreshTxnMutation();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setDeleting(false); }
  };

  // Feature 3 — apply scope choice from the cat-edit "scope" stage
  const applyCategoryChange = async (scope) => {
    if (!detail || !catEdit?.newCategory) return;
    try {
      if (scope === "all") {
        // Save a per-user rule + retroactively recategorise every matching txn
        await api.recategorizeMerchant(detail.merchant, catEdit.newCategory);
        toast?.(`All "${detail.merchant}" transactions updated`, "success");
      } else {
        // Just this one
        await api.updateTransaction(detail.id, { category: catEdit.newCategory });
        toast?.("Category updated", "success");
      }
      // Patch the open sheet in place instead of closing — the user was
      // in the middle of editing and probably wants to change other things
      // (flag, note, receipt) without re-opening.
      setDetail({ ...detail, category: catEdit.newCategory });
      setCatEdit(null);
      refreshTxnMutation();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    }
  };

  // ── Filter + sort pipeline ─────────────────────────────────────
  const filtered = useMemo(() => {
    let rows = transactions.filter(t => {
      // Cash / Credit split runs first — the tab is conceptually two
      // separate lists, not one list with a soft filter.
      const credit = isCreditTxn(t);
      if (side === "cash"   && credit) return false;
      if (side === "credit" && !credit) return false;
      if (search) {
        const q = search.toLowerCase();
        if (!(t.merchant || "").toLowerCase().includes(q) &&
            !(t.category || "").toLowerCase().includes(q)) return false;
      }
      if (catFilter && t.category !== catFilter) return false;
      if (acctFilter !== "all" && String(t.accountId) !== String(acctFilter)) return false;
      if (clearedFilter === "cleared"    && !(t.cleared && !t.reconciliationId)) return false;
      if (clearedFilter === "uncleared"  && t.cleared) return false;
      if (clearedFilter === "reconciled" && !t.reconciliationId) return false;
      if (flagFilter && t.flagColor !== flagFilter) return false;
      return true;
    });
    const cmp = {
      date_desc:  (a, b) => (b.date || "").localeCompare(a.date || "") || b.id - a.id,
      date_asc:   (a, b) => (a.date || "").localeCompare(b.date || "") || a.id - b.id,
      amount_asc: (a, b) => Number(a.amount) - Number(b.amount), // most negative first → biggest expense
      amount_desc:(a, b) => Number(b.amount) - Number(a.amount), // most positive first → biggest income
      // Receipts first (has_attachment DESC), then newest within each bucket.
      has_receipt:(a, b) =>
        (b.hasAttachment ? 1 : 0) - (a.hasAttachment ? 1 : 0)
        || (b.date || "").localeCompare(a.date || "")
        || b.id - a.id,
    }[sort] || ((a, b) => 0);
    return [...rows].sort(cmp);
  }, [transactions, search, catFilter, acctFilter, sort, side, creditAccountIds, clearedFilter, flagFilter]);

  // Running balance — Quicken-style. Only meaningful when a single account
  // is selected; otherwise the number would jump between accounts. Walks
  // the filtered rows in chronological order from an implicit opening
  // balance of (current_balance − sum(amounts in view)) and stamps each
  // row with its post-transaction balance.
  const runningBalances = useMemo(() => {
    if (acctFilter === "all") return null;
    const acct = accounts.find(a => String(a.id) === String(acctFilter));
    if (!acct) return null;
    const current = Number(acct.balance) || 0;
    const chrono = [...filtered].sort((a, b) =>
      (a.date || "").localeCompare(b.date || "") || a.id - b.id
    );
    const totalInView = chrono.reduce((s, t) => s + Number(t.amount || 0), 0);
    let running = current - totalInView;
    const map = new Map();
    for (const t of chrono) {
      running += Number(t.amount || 0);
      map.set(t.id, running);
    }
    return map;
  }, [filtered, acctFilter, accounts]);
  // Decorate the filtered rows with their running balance so the render
  // can reach it directly on `t`. Not part of the primary useMemo so the
  // balance re-computes without invalidating the sort.
  const filteredWithBalance = useMemo(() => {
    if (!runningBalances) return filtered;
    return filtered.map(t => ({ ...t, runningBalance: runningBalances.get(t.id) }));
  }, [filtered, runningBalances]);

  // Group by date for the rendered list.
  // BUG FIX: when sorted by amount, transactions aren't ordered by date so
  // grouping creates many tiny groups with possible duplicate dates (which
  // collided with React keys → other tabs misrendering). For amount sorts
  // we render a single flat group with no date header.
  const isAmountSort = sort === "amount_asc" || sort === "amount_desc";
  const isFlatSort = isAmountSort || sort === "has_receipt";
  const grouped = useMemo(() => {
    if (filteredWithBalance.length === 0) return [];
    if (isFlatSort) {
      // Single flat group — date headers don't make sense when sorted by
      // amount or receipt-first (both scatter dates arbitrarily).
      return [{ date: "__flat__", items: filteredWithBalance }];
    }
    // Date sort: group consecutive same-date rows. Keys use date + index of
    // the group to avoid duplicates even if dates ever repeat.
    const groups = [];
    let currentKey = null;
    for (const t of filteredWithBalance) {
      const k = t.date || "—";
      if (k !== currentKey) {
        groups.push({ date: k, items: [] });
        currentKey = k;
      }
      groups[groups.length - 1].items.push(t);
    }
    return groups;
  }, [filteredWithBalance, isFlatSort]);

  const fmtGroupDate = (d) => {
    if (!d || d === "—") return "Undated";
    const dt = parseLocalDate(d) ?? new Date(d);
    if (isNaN(dt)) return d;
    const today = new Date();   today.setHours(0,0,0,0);
    const yest = new Date(today); yest.setDate(today.getDate() - 1);
    const dtTrim = new Date(dt); dtTrim.setHours(0,0,0,0);
    if (dtTrim.getTime() === today.getTime()) return "Today";
    if (dtTrim.getTime() === yest.getTime())  return "Yesterday";
    const sameYear = dt.getFullYear() === today.getFullYear();
    return dt.toLocaleDateString(undefined, {
      weekday: "short", month: "short", day: "numeric",
      year: sameYear ? undefined : "numeric",
    });
  };

  // Skip internal transfers when totalling a day — moving money between
  // your own accounts isn't income or spending, so it shouldn't skew the
  // day's net line at the top of the group.
  const groupTotal = (items) =>
    items.reduce((s, t) => (t.isTransfer ? s : s + Number(t.amount)), 0);

  // Group accounts by institution for the filter dropdown.
  // Scoped to the current side so the dropdown only ever offers accounts
  // that match the cash/credit pill.
  const accountsByBank = useMemo(() => {
    const map = new Map();
    for (const a of accounts) {
      const credit = a.type === "credit";
      if (side === "cash"   && credit) continue;
      if (side === "credit" && !credit) continue;
      const bank = a.institution || "Manual";
      if (!map.has(bank)) map.set(bank, []);
      map.get(bank).push(a);
    }
    return [...map.entries()];
  }, [accounts, side]);

  const activeFilterCount = (catFilter ? 1 : 0) + (acctFilter !== "all" ? 1 : 0) + (sort !== "date_desc" ? 1 : 0) + (clearedFilter !== "all" ? 1 : 0) + (flagFilter ? 1 : 0);

  const submit = async (e) => {
    e.preventDefault();
    setAdding(true);
    try {
      const signed = form.sign === "in" ? Math.abs(Number(form.amount)) : -Math.abs(Number(form.amount));
      await api.createTransaction({
        date: form.date,
        merchant: form.merchant.trim(),
        category: form.category,
        amount: signed,
        accountId: form.account_id ? Number(form.account_id) : undefined,
        note: form.note.trim() || undefined,
        check_number: form.check_number.trim() || undefined,
      });
      toast?.("Transaction added", "success");
      setShowAdd(false);
      setForm({ date: today, merchant: "", amount: "", category: "Other", account_id: "", note: "", sign: "out", check_number: "" });
      setPayeeHintApplied(null);
      refreshTxnMutation();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setAdding(false); }
  };

  const inputCls = `w-full px-3 py-2.5 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  // Merchant-rule + txn-recategorize picker categories.
  // Priority order:
  //   1. User's actual `categories` rows (custom created + defaults)
  //   2. Any budget category the user has set up that isn't already a row
  //      in `categories` — custom budget labels ("Pet Supplies", "Rainy
  //      Day", etc) that were created via the budgets tab need to be
  //      selectable here too, or the user can't attach a merchant rule to
  //      their custom category.
  //   3. Built-in category keys as a last-ditch fallback for fresh installs
  //      where `categories` hasn't been seeded yet.
  // Card budgets (account-scoped, category starts with "card:") are skipped
  // since they're not a real spending category the user would pick.
  const catList = (() => {
    const seen = new Set();
    const list = [];
    const push = (name) => {
      const trimmed = String(name || "").trim();
      if (!trimmed) return;
      if (seen.has(trimmed.toLowerCase())) return;
      seen.add(trimmed.toLowerCase());
      list.push(trimmed);
    };
    if (categories && categories.length > 0) {
      for (const c of categories) push(c.name);
    } else {
      for (const c of Object.keys(CAT_COLORS)) push(c);
    }
    for (const b of budgets || []) {
      if (b.accountId) continue;
      push(b.category);
    }
    return list;
  })();

  return (
    <div className="space-y-3">
      {/* Search + cash/credit pill + filters + add */}
      <div className="flex items-center gap-2">
        <div className={`flex items-center gap-3 px-4 py-2.5 ${theme.surface} border ${theme.border} rounded-xl flex-1 min-w-0`}>
          <Search className={`w-4 h-4 ${theme.textSubtle} flex-shrink-0`} />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search transactions…"
            className={`flex-1 min-w-0 bg-transparent text-sm focus:outline-none ${theme.text}`} />
          {search && (
            <button onClick={() => setSearch("")}><X className={`w-4 h-4 ${theme.textSubtle}`} /></button>
          )}
        </div>
        {/* Cash / Credit slider — splits the entire list in two. Defaults to
            "cash" on every mount; intentionally not persisted. */}
        <div className={`flex items-center p-1 rounded-xl border ${theme.border} ${theme.surface} flex-shrink-0`} role="tablist" aria-label="Account type">
          {["cash", "credit"].map(s => {
            const active = side === s;
            return (
              <button key={s} role="tab" aria-selected={active}
                onClick={() => setSide(s)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold capitalize transition ${
                  active
                    ? "bg-violet-500 text-white shadow-sm shadow-violet-500/30"
                    : theme.textMuted
                }`}>
                {s}
              </button>
            );
          })}
        </div>
        <motion.button whileTap={{ scale: 0.94 }} onClick={() => setShowFilters(!showFilters)}
          className={`relative p-2.5 rounded-xl border ${theme.border} ${theme.surface} flex-shrink-0`}>
          <Settings className={`w-5 h-5 ${activeFilterCount > 0 ? "text-violet-500" : theme.textSubtle}`} />
          {activeFilterCount > 0 && (
            <span className="absolute -top-1 -right-1 w-4 h-4 bg-violet-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center">
              {activeFilterCount}
            </span>
          )}
        </motion.button>
        <motion.button whileTap={{ scale: 0.94 }} onClick={() => setShowTransfer(true)}
          title="Transfer between accounts"
          className={`p-2.5 rounded-xl border ${theme.border} ${theme.surface} ${theme.hover} flex-shrink-0`}>
          <ArrowUpRight className={`w-5 h-5 ${theme.textSubtle}`} />
        </motion.button>
        <motion.button whileTap={{ scale: 0.94 }} onClick={() => setShowAdd(true)}
          className="bg-violet-500 hover:bg-violet-600 text-white p-2.5 rounded-xl shadow-sm shadow-violet-500/30 flex-shrink-0">
          <Plus className="w-5 h-5" />
        </motion.button>
      </div>

      {/* Filter row (collapsible) */}
      <AnimatePresence initial={false}>
        {showFilters && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }}
            className={`${theme.surface} border ${theme.border} rounded-2xl overflow-hidden`}>
            <div className="p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Account</label>
                  <select value={acctFilter} onChange={e => setAcctFilter(e.target.value)} className={inputCls}>
                    <option value="all">All accounts</option>
                    {accountsByBank.map(([bank, accts]) => (
                      <optgroup key={bank} label={bank}>
                        {accts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Category</label>
                  <select value={catFilter} onChange={e => setCatFilter(e.target.value)} className={inputCls}>
                    <option value="">All categories</option>
                    {catList.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Sort by</label>
                  <select value={sort} onChange={e => setSort(e.target.value)} className={inputCls}>
                    <option value="date_desc">Newest first</option>
                    <option value="date_asc">Oldest first</option>
                    <option value="amount_asc">Highest expense</option>
                    <option value="amount_desc">Highest income</option>
                    <option value="has_receipt">Has receipt</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Clearing status</label>
                  <select value={clearedFilter} onChange={e => setClearedFilter(e.target.value)} className={inputCls}>
                    <option value="all">All</option>
                    <option value="uncleared">Uncleared only</option>
                    <option value="cleared">Cleared (draft)</option>
                    <option value="reconciled">Reconciled (locked)</option>
                  </select>
                </div>
                <div>
                  <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Flag</label>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button type="button" onClick={() => setFlagFilter("")}
                      className={`px-2 py-1 rounded-lg text-xs font-semibold ${!flagFilter ? "bg-violet-500 text-white" : `${theme.surface} border ${theme.border}`}`}>
                      Any
                    </button>
                    {["red", "orange", "amber", "emerald", "sky", "violet", "rose"].map(c => (
                      <button key={c} type="button" onClick={() => setFlagFilter(c === flagFilter ? "" : c)}
                        className={`w-6 h-6 rounded-full bg-${c}-500 ${flagFilter === c ? "ring-2 ring-offset-2 ring-violet-500" : ""}`}
                        aria-label={c} />
                    ))}
                  </div>
                </div>
              </div>
              {/* Saved views strip */}
              {savedViews.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mr-1`}>Views:</span>
                  {savedViews.map(v => (
                    <button key={v.id} type="button" onClick={() => {
                      const c = v.config || {};
                      setCatFilter(c.catFilter || "");
                      setAcctFilter(c.acctFilter || "all");
                      setSort(c.sort || "date_desc");
                      setClearedFilter(c.clearedFilter || "all");
                      setFlagFilter(c.flagFilter || "");
                    }}
                    className={`px-2 py-1 rounded-lg text-xs ${theme.surface} border ${theme.border} hover:border-violet-500 flex items-center gap-1`}>
                      {v.name}
                      <span onClick={async (e) => {
                        e.stopPropagation();
                        if (!window.confirm(`Delete view "${v.name}"?`)) return;
                        try { await api.deleteSavedView(v.id); setSavedViews(await api.listSavedViews()); }
                        catch { toast?.("Failed to delete view", "error"); }
                      }} className={`ml-1 ${theme.textSubtle} hover:text-rose-500`}>×</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-3">
                {activeFilterCount > 0 && (
                  <button onClick={() => {
                    setCatFilter(""); setAcctFilter("all"); setSort("date_desc");
                    setClearedFilter("all"); setFlagFilter("");
                  }}
                    className={`text-xs font-medium ${theme.textSubtle} hover:text-violet-500`}>
                    Clear filters
                  </button>
                )}
                {activeFilterCount > 0 && (
                  <button onClick={() => setShowSaveViewSheet(true)}
                    className="text-xs font-semibold text-violet-500 hover:underline">
                    Save current view
                  </button>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Save-view dialog */}
      <Sheet open={showSaveViewSheet} onClose={() => { setShowSaveViewSheet(false); setNewViewName(""); }}
        title="Save this view" theme={theme}>
        <div className="space-y-3">
          <input value={newViewName} onChange={e => setNewViewName(e.target.value)}
            placeholder="e.g. Groceries this month" className={inputCls} autoFocus />
          <div className={`text-xs ${theme.textSubtle}`}>
            Saves the current filter, sort, clearing status, and flag colour under a name you can re-apply from the filter panel.
          </div>
          <div className="flex gap-2">
            <button onClick={() => { setShowSaveViewSheet(false); setNewViewName(""); }}
              className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>Cancel</button>
            <button onClick={async () => {
              if (!newViewName.trim()) return;
              try {
                await api.createSavedView(newViewName.trim(), {
                  catFilter, acctFilter, sort, clearedFilter, flagFilter,
                });
                setSavedViews(await api.listSavedViews());
                setShowSaveViewSheet(false); setNewViewName("");
                toast?.("View saved", "success");
              } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
            }} className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600">Save</button>
          </div>
        </div>
      </Sheet>

      {/* Scheduled income — pinned above the transaction list. Only shown
          when the user actually has upcoming scheduled rows; hidden
          entirely otherwise so it doesn't take up empty space for users
          who never touch this feature. */}
      {scheduled.length > 0 && (
        <div className={`${theme.surface} rounded-2xl border ${theme.border} overflow-hidden`}>
          <div className={`px-4 py-2.5 border-b ${theme.border} flex items-center justify-between`}>
            <div className="flex items-center gap-1.5">
              <Calendar className={`w-3.5 h-3.5 ${theme.textSubtle}`} />
              <span className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider`}>
                Scheduled ({scheduled.length})
              </span>
            </div>
            <button type="button"
              onClick={() => { setCopyFrom(null); setShowScheduleForm(true); }}
              className="text-xs font-semibold text-violet-500 flex items-center gap-1">
              <Plus className="w-3 h-3" /> Schedule
            </button>
          </div>
          <div className={`divide-y ${theme.divide}`}>
            {scheduled.map(s => {
              const SIcon = CAT_ICONS[s.category] || Briefcase;
              const sColor = CAT_COLORS[s.category] || "#64748b";
              const isPositive = Number(s.amount) >= 0;
              return (
                <button key={s.id} type="button"
                  onClick={() => setDetail(s)}
                  className={`w-full flex items-center gap-3 px-4 py-2.5 text-left ${theme.hover}`}>
                  <div className={`w-9 h-9 rounded-full flex-shrink-0 flex items-center justify-center ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
                    <SIcon className="w-4 h-4" style={{ color: sColor }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                      <div className="font-medium text-sm truncate">{s.merchant}</div>
                      <ScheduledPill isScheduled darkMode={darkMode} />
                      {s.budgetExpectedIncome ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-500"
                          title="Counts toward the Budgets tab's expected income">
                          <Sparkles className="w-2.5 h-2.5" /> Budget Expected
                        </span>
                      ) : null}
                      {s.recurringKind && s.recurringKind !== "none" ? (
                        <span className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full ${darkMode ? "bg-slate-800 text-slate-300" : "bg-slate-100 text-slate-600"}`}
                          title={s.chainCount > 1
                            ? `Repeats ${s.recurringKind === "custom" ? `every ${s.recurringDays}d` : s.recurringKind} — ${s.chainCount - 1} more scheduled in the background. Only the next occurrence shows here.`
                            : "Repeats — next occurrence spawns when adopted"}>
                          <Repeat className="w-2.5 h-2.5" />
                          {s.recurringKind === "custom" ? `every ${s.recurringDays}d` : s.recurringKind}
                          {s.chainCount > 1 ? ` · +${s.chainCount - 1} more` : null}
                        </span>
                      ) : null}
                    </div>
                    <div className={`text-xs ${theme.textSubtle} truncate`}>
                      Expected {s.date} · <span className="private-name" tabIndex={0}>{s.accountName || "—"}</span>
                    </div>
                  </div>
                  <div className={`font-semibold text-sm flex-shrink-0 private-amount ${
                    isPositive ? "text-emerald-500" : ""
                  }`} tabIndex={0}>
                    {isPositive ? "+" : "−"}{fmt(Math.abs(Number(s.amount)))}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Empty-state schedule CTA — only for users who have zero scheduled
          rows AND at least one real transaction (so it doesn't clutter the
          empty-app state). Gives a discoverable entry point. */}
      {scheduled.length === 0 && transactions.length > 0 && (
        <button type="button"
          onClick={() => { setCopyFrom(null); setShowScheduleForm(true); }}
          className={`w-full ${theme.surface} border ${theme.border} border-dashed rounded-2xl px-4 py-2.5 text-left flex items-center gap-2 ${theme.textSubtle} hover:text-violet-500 transition-colors`}>
          <Calendar className="w-3.5 h-3.5" />
          <span className="text-xs font-medium">
            Schedule an upcoming paycheck or bill…
          </span>
          <Plus className="w-3.5 h-3.5 ml-auto" />
        </button>
      )}

      {/* Grouped transaction list */}
      {grouped.length === 0 ? (
        <div className={`${theme.surface} rounded-2xl border ${theme.border} px-5 py-12 text-center text-sm ${theme.textSubtle}`}>
          {search || activeFilterCount > 0
            ? "No matching transactions"
            : side === "credit"
              ? "No credit-card transactions yet."
              : "No transactions yet — connect a bank to get started."}
        </div>
      ) : (
        <div className="space-y-3">
          {grouped.map((group, gIdx) => {
            const total = groupTotal(group.items);
            const isFlat = group.date === "__flat__";
            return (
              // Composite key avoids React key collisions even if two groups
              // ever share a date string (shouldn't happen post-fix but cheap defense).
              <div key={`${group.date}__${gIdx}`}>
                {!isFlat && (
                  <div className="flex items-center justify-between px-1 pb-1.5">
                    <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider`}>
                      {fmtGroupDate(group.date)}
                    </div>
                    <div className={`text-[11px] font-semibold private-amount ${total >= 0 ? "text-emerald-500" : theme.textSubtle}`} tabIndex={0}>
                      {total >= 0 ? "+" : "−"}{fmt(Math.abs(total))}
                    </div>
                  </div>
                )}
                <div className={`${theme.surface} rounded-2xl border ${theme.border} overflow-hidden`}>
                  {group.items.map((t, i) => {
                    const Icon = CAT_ICONS[t.category] || Briefcase;
                    const color = CAT_COLORS[t.category] || "#64748b";
                    const voided = !!t.voidedAt;
                    // Merchant display rename — the join in the SELECT emits
                    // merchantDisplayName from merchant_rules; fall back to raw.
                    const shownMerchant = t.merchantDisplayName || t.merchant;
                    // Running balance appears only when a single account is
                    // selected; the meaning would be nonsensical otherwise.
                    const showBalance = acctFilter !== "all" && t.runningBalance !== undefined;
                    return (
                      <motion.button key={t.id}
                        whileTap={{ scale: 0.985 }}
                        onClick={() => setDetail(t)}
                        className={`w-full flex items-center gap-3 px-4 py-3 text-left ${i < group.items.length - 1 ? `border-b ${theme.border}` : ""} ${theme.hover} transition-colors ${voided ? "opacity-60 line-through" : ""}`}>
                        {t.flagColor ? (
                          <div className={`w-1.5 h-9 rounded-full flex-shrink-0 bg-${t.flagColor}-500`} />
                        ) : null}
                        <div className={`w-10 h-10 rounded-full flex-shrink-0 flex items-center justify-center ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
                          <Icon className="w-4 h-4" style={{ color }} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <div className="font-medium text-sm truncate">{shownMerchant}</div>
                            <PendingPill pending={t.pending} darkMode={darkMode} />
                            <TransferPill isTransfer={t.isTransfer} darkMode={darkMode} />
                            <AutomationErrorPill hasError={t.hasAutomationError} darkMode={darkMode} />
                            {voided && (
                              <span className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded ${darkMode ? "bg-slate-800 text-slate-400" : "bg-slate-100 text-slate-500"}`}>Void</span>
                            )}
                            {t.reconciliationId ? (
                              <span className="text-[9px] font-bold uppercase text-emerald-500">R</span>
                            ) : t.cleared ? (
                              <span className={`text-[9px] font-bold uppercase ${theme.textSubtle}`}>c</span>
                            ) : null}
                          </div>
                          <div className={`text-xs ${theme.textSubtle} truncate`}>
                            {isFlat ? `${t.date} · ` : ""}{t.checkNumber ? `#${t.checkNumber} · ` : ""}{t.category} · <span className="private-name" tabIndex={0}>{t.accountName || "—"}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 flex-shrink-0">
                          <ReceiptMarker hasAttachment={t.hasAttachment} />
                          {/* Mark-Present state marker. Red = user flipped
                              is_scheduled 1→0 but Plaid hasn't adopted
                              yet (pending confirmation). Green = Plaid
                              has since adopted + stamped its id. Plain
                              Plaid arrivals and ordinary manual rows
                              show nothing. */}
                          {t.manuallyMarkedPresentAt ? (
                            <Check
                              className={`w-4 h-4 ${t.plaidTransactionId ? "text-emerald-500" : "text-rose-500"}`}
                              title={t.plaidTransactionId
                                ? "Marked present and confirmed by Plaid"
                                : "Marked present — pending Plaid confirmation"} />
                          ) : null}
                          <div className="text-right">
                            <div className={`font-semibold text-sm private-amount ${
                              t.isTransfer ? "text-sky-500" : Number(t.amount) >= 0 ? "text-emerald-500" : ""
                            }`} tabIndex={0}>
                              {t.isTransfer ? "±" : Number(t.amount) >= 0 ? "+" : "−"}{fmt(Math.abs(Number(t.amount)))}
                            </div>
                            {showBalance && (
                              <div className={`text-[10px] ${theme.textSubtle} private-amount tabular-nums`} tabIndex={0}>
                                bal {fmt(t.runningBalance)}
                              </div>
                            )}
                          </div>
                        </div>
                      </motion.button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add transaction sheet */}
      <Sheet open={showAdd} onClose={() => setShowAdd(false)} title="Add Transaction" theme={theme}>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Type</label>
            <div className={`flex p-1 rounded-xl ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
              <button type="button" onClick={() => setForm({ ...form, sign: "out" })}
                className={`flex-1 py-2 rounded-lg text-sm font-semibold transition ${form.sign === "out" ? (darkMode ? "bg-slate-900 shadow text-rose-400" : "bg-white shadow text-rose-600") : theme.textMuted}`}>
                Expense
              </button>
              <button type="button" onClick={() => setForm({ ...form, sign: "in" })}
                className={`flex-1 py-2 rounded-lg text-sm font-semibold transition ${form.sign === "in" ? (darkMode ? "bg-slate-900 shadow text-violet-400" : "bg-white shadow text-violet-600") : theme.textMuted}`}>
                Income
              </button>
            </div>
          </div>
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Date</label>
            <input type="date" required value={form.date} onChange={e => setForm({ ...form, date: e.target.value })}
              className={inputCls} />
          </div>
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Merchant / Description</label>
            <input required value={form.merchant}
              onChange={e => setForm({ ...form, merchant: e.target.value })}
              onBlur={async e => {
                const q = e.target.value.trim();
                if (q.length < 2) return;
                try {
                  const { hit } = await api.payeeHint(q);
                  if (!hit) return;
                  // Prefill category + account IFF the user hasn't already
                  // picked non-defaults. This avoids overwriting a deliberate
                  // choice with a stale memory.
                  const patch = {};
                  if (form.category === "Other") patch.category = hit.category;
                  if (!form.account_id && hit.accountId) patch.account_id = String(hit.accountId);
                  if (Object.keys(patch).length) {
                    setForm(f => ({ ...f, ...patch }));
                    setPayeeHintApplied(`Prefilled from a past ${q} entry`);
                  }
                } catch { /* silent — hint is best-effort */ }
              }}
              placeholder="Whole Foods" className={inputCls} />
            {payeeHintApplied && (
              <div className="text-[10px] text-emerald-500 mt-1">{payeeHintApplied}</div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Amount</label>
              <input type="number" step="0.01" min="0" required value={form.amount}
                onChange={e => setForm({ ...form, amount: e.target.value })}
                placeholder="0.00" className={inputCls} />
            </div>
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Category</label>
              <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}
                className={inputCls}>
                {catList.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Account</label>
              <select value={form.account_id} onChange={e => setForm({ ...form, account_id: e.target.value })}
                className={inputCls}>
                <option value="">— No account —</option>
                {accounts.map(a => <option key={a.id} value={a.id}>{a.name}{a.institution ? ` · ${a.institution}` : ""}</option>)}
              </select>
            </div>
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Check # (optional)</label>
              <input value={form.check_number} onChange={e => setForm({ ...form, check_number: e.target.value })}
                placeholder="1024" className={inputCls} />
            </div>
          </div>
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Note (optional)</label>
            <textarea value={form.note} onChange={e => setForm({ ...form, note: e.target.value })}
              rows={2} className={`${inputCls} resize-none`} />
          </div>
          <div className="flex gap-2 pt-2">
            <button type="button" onClick={() => setShowAdd(false)}
              className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>
              Cancel
            </button>
            <motion.button whileTap={{ scale: 0.97 }} type="submit" disabled={adding}
              className="flex-1 bg-violet-500 hover:bg-violet-600 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60">
              {adding ? "Adding…" : "Add transaction"}
            </motion.button>
          </div>
        </form>
      </Sheet>

      {/* Transfer between accounts sheet */}
      <TransferSheet open={showTransfer} onClose={() => setShowTransfer(false)}
        accounts={accounts} theme={theme} darkMode={darkMode} toast={toast}
        onSaved={() => { setShowTransfer(false); refreshTxnMutation(); }} />

      {/* Transaction detail / delete sheet */}
      <Sheet open={!!detail} onClose={() => {
        setDetail(null); setCatEdit(null); setSplitDraft(null);
        if (receiptState.url) URL.revokeObjectURL(receiptState.url);
        setReceiptState({ url: null, loading: false, error: null, uploading: false });
      }} title="Transaction" theme={theme}>
        {detail && (() => {
          const Icon = CAT_ICONS[detail.category] || Briefcase;
          const color = CAT_COLORS[detail.category] || "#64748b";
          const isIncome = Number(detail.amount) >= 0;

          // Stage 2: ask scope after a new category is picked
          if (catEdit?.stage === "scope") {
            const NewIcon = CAT_ICONS[catEdit.newCategory] || Briefcase;
            const newColor = CAT_COLORS[catEdit.newCategory] || "#64748b";
            return (
              <div className="space-y-4">
                <div className="text-center py-2">
                  <div className="flex items-center justify-center gap-2 mb-3">
                    <div className={`w-10 h-10 rounded-full flex items-center justify-center ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
                      <Icon className="w-4 h-4" style={{ color }} />
                    </div>
                    <ArrowUpRight className={`w-4 h-4 ${theme.textSubtle} rotate-45`} />
                    <div className={`w-10 h-10 rounded-full flex items-center justify-center ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
                      <NewIcon className="w-4 h-4" style={{ color: newColor }} />
                    </div>
                  </div>
                  <p className="text-sm font-medium">Change <span className="font-semibold">{detail.merchant}</span> to <span className="font-semibold">{catEdit.newCategory}</span>?</p>
                  <p className={`text-xs ${theme.textSubtle} mt-1`}>
                    Apply this change to which transactions?
                  </p>
                </div>
                <div className="space-y-2">
                  <motion.button whileTap={{ scale: 0.97 }} onClick={() => applyCategoryChange("one")}
                    className={`w-full p-3.5 rounded-2xl border ${theme.border} text-left ${theme.hover}`}>
                    <div className="font-semibold text-sm">Just this one</div>
                    <div className={`text-xs ${theme.textSubtle} mt-0.5`}>Only this transaction is recategorised.</div>
                  </motion.button>
                  <motion.button whileTap={{ scale: 0.97 }} onClick={() => applyCategoryChange("all")}
                    className="w-full p-3.5 rounded-2xl border border-violet-500 bg-violet-500/10 text-left">
                    <div className="font-semibold text-sm text-violet-600 dark:text-violet-400">All transactions from {detail.merchant}</div>
                    <div className={`text-xs ${theme.textSubtle} mt-0.5`}>Saves a rule so future syncs auto-apply this category too.</div>
                  </motion.button>
                </div>
                <button type="button" onClick={() => setCatEdit(null)}
                  className={`w-full py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>
                  Cancel
                </button>
              </div>
            );
          }

          // Stage 1: pick a new category
          if (catEdit?.stage === "pick") {
            return (
              <div className="space-y-3">
                <p className={`text-sm ${theme.textSubtle}`}>Pick a new category for {detail.merchant}</p>
                <div className="grid grid-cols-2 gap-2 max-h-[55vh] overflow-y-auto">
                  {catList.map(c => {
                    const CIcon = CAT_ICONS[c] || Briefcase;
                    const cColor = CAT_COLORS[c] || "#64748b";
                    const isCurrent = c === detail.category;
                    return (
                      <button key={c} type="button" disabled={isCurrent}
                        onClick={() => setCatEdit({ stage: "scope", newCategory: c })}
                        className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border text-sm text-left ${theme.hover} ${
                          isCurrent ? "opacity-50" : ""
                        } ${theme.border}`}>
                        <div className="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0"
                             style={{ backgroundColor: `${cColor}20` }}>
                          <CIcon className="w-3.5 h-3.5" style={{ color: cColor }} />
                        </div>
                        <span className="font-medium truncate">{c}</span>
                      </button>
                    );
                  })}
                </div>
                <button type="button" onClick={() => setCatEdit(null)}
                  className={`w-full py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>
                  Cancel
                </button>
              </div>
            );
          }

          // Default: detail view
          return (
            <div className="space-y-4">
              <div className="flex flex-col items-center text-center py-4">
                <div className={`w-16 h-16 rounded-full flex items-center justify-center mb-3 ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
                  <Icon className="w-7 h-7" style={{ color }} />
                </div>
                <div className="flex items-center gap-2 flex-wrap justify-center">
                  <div className="text-xl font-semibold">{detail.merchant}</div>
                  <PendingPill pending={detail.pending} darkMode={darkMode} />
                  <TransferPill isTransfer={detail.isTransfer} darkMode={darkMode} />
                  {/* Mark-Present state marker. Same red-vs-green logic
                      as the register row — red until Plaid adopts, then
                      green so the user can see confirmation at a glance. */}
                  {detail.manuallyMarkedPresentAt ? (
                    <span className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                      detail.plaidTransactionId
                        ? (darkMode ? "bg-emerald-500/15 text-emerald-400" : "bg-emerald-50 text-emerald-600")
                        : (darkMode ? "bg-rose-500/15 text-rose-400" : "bg-rose-50 text-rose-600")
                    }`}
                      title={detail.plaidTransactionId
                        ? "Marked present and confirmed by Plaid"
                        : "Marked present — pending Plaid confirmation"}>
                      <Check className="w-3 h-3" />
                      {detail.plaidTransactionId ? "Confirmed" : "Pending Plaid"}
                    </span>
                  ) : null}
                  <ScheduledPill isScheduled={detail.isScheduled} darkMode={darkMode} />
                  <AutomationErrorPill hasError={detail.hasAutomationError} darkMode={darkMode} />
                </div>
                <div className={`text-3xl font-bold mt-2 ${
                  detail.isTransfer ? "text-sky-500" : isIncome ? "text-emerald-500" : ""
                }`}>
                  {detail.isTransfer ? "±" : isIncome ? "+" : "−"}{fmt(Math.abs(Number(detail.amount)))}
                </div>
                {!!detail.pending && (
                  <p className={`text-[11px] ${theme.textSubtle} mt-2 max-w-[260px]`}>
                    Authorized but not yet settled by your bank. The amount or
                    merchant name may change once it posts.
                  </p>
                )}
                {!!detail.isTransfer && (
                  <p className={`text-[11px] ${theme.textSubtle} mt-2 max-w-[260px]`}>
                    Internal transfer between your own accounts — excluded
                    from income, spending, and budget totals.
                  </p>
                )}
                {!!detail.isScheduled && (
                  <p className={`text-[11px] ${theme.textSubtle} mt-2 max-w-[260px]`}>
                    Scheduled — expected to arrive on this date. Excluded
                    from budget + income totals until adopted by a real
                    transaction from your bank (or you mark it arrived).
                  </p>
                )}
              </div>
              <div className={`${darkMode ? "bg-slate-800/50" : "bg-slate-50"} rounded-2xl divide-y ${theme.divide}`}>
                {(detail.isScheduled || !detail.plaidTransactionId) ? (
                  <div className={`w-full px-4 py-3 flex items-center justify-between gap-3`}>
                    <span className={`text-sm ${theme.textSubtle}`}>Date</span>
                    <div className="flex items-center gap-2">
                      <button type="button"
                        onClick={async () => {
                          const newDate = todayLocal();
                          if (newDate === detail.date) return;
                          try {
                            await api.updateTransaction(detail.id, { date: newDate });
                            setDetail({ ...detail, date: newDate });
                            refreshTxnMutation();
                            toast?.("Date set to today", "success");
                          } catch (err) {
                            toast?.("Failed: " + (err.message || ""), "error");
                          }
                        }}
                        className={`text-[10px] font-medium ${theme.textSubtle} hover:text-violet-500`}>
                        today?
                      </button>
                      <input
                        type="date"
                        value={detail.date || ""}
                        onChange={async (e) => {
                          const newDate = e.target.value;
                          if (!newDate || newDate === detail.date) return;
                          try {
                            await api.updateTransaction(detail.id, { date: newDate });
                            setDetail({ ...detail, date: newDate });
                            refreshTxnMutation();
                            toast?.("Date updated", "success");
                          } catch (err) {
                            toast?.("Failed: " + (err.message || ""), "error");
                          }
                        }}
                        className={`text-sm font-medium bg-transparent outline-none ${theme.text}`}
                      />
                    </div>
                  </div>
                ) : (
                  <DetailRow label="Date"     value={detail.date} theme={theme} />
                )}
                {/* Category row tappable to change */}
                <button type="button" onClick={() => setCatEdit({ stage: "pick" })}
                  className={`w-full flex items-center justify-between px-4 py-3 ${theme.hover} transition-colors`}>
                  <span className={`text-sm ${theme.textSubtle}`}>Category</span>
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    {detail.category}
                    <Pencil className={`w-3.5 h-3.5 ${theme.textSubtle}`} />
                  </span>
                </button>
                <DetailRow label="Account"  value={detail.accountName || "—"} theme={theme} />
                {detail.checkNumber && <DetailRow label="Check #" value={detail.checkNumber} theme={theme} />}
                {detail.note && <DetailRow label="Note" value={detail.note} theme={theme} />}
              </div>

              {/* Rename this merchant everywhere — creates or updates the
                  merchant_rule with a display_name so every row for this
                  raw merchant string renders under the friendly name. */}
              <button type="button"
                onClick={async () => {
                  const suggested = detail.merchantDisplayName || detail.merchant;
                  const val = window.prompt(
                    `Rename "${detail.merchant}" everywhere it appears?\n\nLeave blank to clear the rename.`,
                    suggested
                  );
                  if (val === null) return;
                  try {
                    // Upsert a merchant rule for this raw merchant, then set its
                    // display_name via PATCH. The recategorize endpoint is the
                    // simplest way to guarantee the rule row exists.
                    await api.recategorizeMerchant(detail.merchant, detail.category);
                    const rules = await api.getMerchantRules();
                    const rule = rules.find(r => r.merchant === detail.merchant);
                    if (rule) {
                      await api.updateMerchantRule(rule.id, {
                        display_name: val.trim() || "",
                      });
                    }
                    toast?.(val.trim() ? `Renamed to "${val.trim()}"` : "Rename cleared", "success");
                    // Update the sheet's copy of the merchant display name
                    // in place so the user can keep editing. The register
                    // itself updates via refreshTxnMutation below.
                    setDetail({ ...detail, merchantDisplayName: val.trim() || null });
                    refreshTxnMutation();
                  } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
                }}
                className={`w-full text-xs font-medium ${theme.textSubtle} hover:text-violet-500 py-2`}>
                rename
              </button>

              {/* Paystub detail — only offered on positive-amount rows.
                  Skipped for transfers since those aren't real income. */}
              {isIncome && !detail.isTransfer && (
                <div className={`rounded-2xl border ${theme.border} p-4`}>
                  <div className="flex items-center justify-between mb-2">
                    <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider flex items-center gap-1.5`}>
                      <FileText className="w-3 h-3" /> Paystub detail
                    </div>
                    <button type="button"
                      onClick={() => setPaystubEdit(detail)}
                      className="text-xs font-semibold text-violet-500 flex items-center gap-1">
                      <Pencil className="w-3 h-3" />
                      {detail.paystub ? "Edit" : "Add detail"}
                    </button>
                  </div>
                  {detail.paystub ? (
                    <div className="space-y-1.5 text-xs">
                      {detail.paystub.companyName && (
                        <div className="flex justify-between">
                          <span className={theme.textSubtle}>Company</span>
                          <span className="font-medium">{detail.paystub.companyName}</span>
                        </div>
                      )}
                      <div className="flex justify-between">
                        <span className={theme.textSubtle}>Gross</span>
                        <span className="font-semibold">{fmt(sumRows(detail.paystub.earnings))}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className={theme.textSubtle}>Deductions</span>
                        <span className="font-semibold text-rose-500">
                          −{fmt(
                            sumRows(detail.paystub.preTax)
                            + sumRows(detail.paystub.taxes)
                            + sumRows(detail.paystub.postTax)
                          )}
                        </span>
                      </div>
                      <div className={`flex justify-between pt-1 border-t ${theme.border}`}>
                        <span className="font-semibold">Net (calculated)</span>
                        <span className="font-bold text-emerald-500">
                          {fmt(
                            sumRows(detail.paystub.earnings)
                            - sumRows(detail.paystub.preTax)
                            - sumRows(detail.paystub.taxes)
                            - sumRows(detail.paystub.postTax)
                          )}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p className={`text-xs ${theme.textSubtle}`}>
                      Break this paycheck out by earnings, taxes, deductions,
                      and deposits — matches what your paystub shows.
                    </p>
                  )}
                </div>
              )}

              {/* Receipt attachment — hidden on scheduled rows (no bank
                  record yet to receipt) AND on split children (child rows
                  reference the parent's receipt, which prevents dupes and
                  keeps the 1-per-txn cap meaningful). */}
              {!detail.isScheduled && !(detail.note || "").startsWith("Split from #") && (
                <div className={`rounded-2xl border ${theme.border} p-4`}>
                  <div className="flex items-center justify-between mb-2">
                    <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider flex items-center gap-1.5`}>
                      <ImageIcon className="w-3 h-3 text-pink-500" /> Receipt
                    </div>
                    {!!detail.hasAttachment && receiptState.url && (
                      <div className="flex gap-2">
                        <button type="button"
                          onClick={() => {
                            // Print flow: pop a minimal window with just the
                            // image, then trigger the browser print dialog.
                            const w = window.open("", "_blank");
                            if (!w) return;
                            w.document.write(`<!doctype html><html><head><title>Receipt — ${
                              detail.merchant.replace(/</g, "&lt;")
                            }</title><style>body{margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#fff}img{max-width:100%;max-height:100vh;object-fit:contain}@media print{body{min-height:auto}img{max-height:none}}</style></head><body><img src="${receiptState.url}" onload="setTimeout(()=>window.print(),200)"/></body></html>`);
                            w.document.close();
                          }}
                          className="text-xs font-semibold text-pink-500 flex items-center gap-1">
                          <Printer className="w-3 h-3" /> Print
                        </button>
                        <button type="button"
                          onClick={async () => {
                            if (!confirm("Delete this receipt?")) return;
                            try {
                              await api.deleteAttachment(detail.id);
                              toast?.("Receipt deleted", "success");
                              if (receiptState.url) URL.revokeObjectURL(receiptState.url);
                              setReceiptState({ url: null, loading: false, error: null, uploading: false });
                              // Keep the sheet open — the user often
                              // wants to re-upload a corrected receipt
                              // right after deleting a bad one.
                              setDetail({ ...detail, hasAttachment: false });
                              refreshTxnMutation();
                            } catch (e) {
                              toast?.("Failed: " + (e.message || ""), "error");
                            }
                          }}
                          className="text-xs font-semibold text-rose-500 flex items-center gap-1">
                          <Trash2 className="w-3 h-3" /> Delete
                        </button>
                      </div>
                    )}
                  </div>
                  {/* Hidden input, triggered by the visible button. Accepts
                      PNG / JPG only — the server rejects everything else. */}
                  <input ref={receiptFileRef} type="file" accept="image/png,image/jpeg"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      if (file.size > 5 * 1024 * 1024) {
                        toast?.("Max 5 MB", "error");
                        return;
                      }
                      setReceiptState(s => ({ ...s, uploading: true, error: null }));
                      try {
                        await api.uploadAttachment(detail.id, file);
                        toast?.("Receipt uploaded", "success");
                        // Refresh the object URL from the new file.
                        if (receiptState.url) URL.revokeObjectURL(receiptState.url);
                        const url = await api.fetchAttachment(detail.id);
                        setReceiptState({ url, loading: false, error: null, uploading: false });
                        refreshTxnMutation();
                      } catch (e) {
                        setReceiptState(s => ({ ...s, uploading: false, error: e.message }));
                        toast?.("Upload failed: " + (e.message || ""), "error");
                      }
                    }}
                  />
                  {detail.hasAttachment ? (
                    receiptState.loading ? (
                      <p className={`text-xs ${theme.textSubtle}`}>Loading receipt…</p>
                    ) : receiptState.error ? (
                      <p className={`text-xs text-rose-500`}>Failed: {receiptState.error}</p>
                    ) : receiptState.url ? (
                      <div className="space-y-2">
                        <img src={receiptState.url} alt="Receipt"
                          className={`w-full rounded-lg border ${theme.border} max-h-80 object-contain bg-white`} />
                        <button type="button"
                          disabled={receiptState.uploading}
                          onClick={() => receiptFileRef.current?.click()}
                          className={`w-full py-2 rounded-lg text-xs font-semibold border ${theme.border} ${theme.hover} flex items-center justify-center gap-1.5 disabled:opacity-60`}>
                          <Upload className="w-3 h-3" />
                          {receiptState.uploading ? "Uploading…" : "Replace receipt"}
                        </button>
                      </div>
                    ) : null
                  ) : (
                    <button type="button"
                      disabled={receiptState.uploading}
                      onClick={() => receiptFileRef.current?.click()}
                      className={`w-full py-2 rounded-lg text-xs font-semibold border ${theme.border} ${theme.hover} text-pink-500 flex items-center justify-center gap-1.5 disabled:opacity-60`}>
                      <Upload className="w-3 h-3" />
                      {receiptState.uploading ? "Uploading…" : "Add receipt (PNG / JPG, 5 MB max)"}
                    </button>
                  )}
                </div>
              )}

              {/* Manual split — only on non-scheduled rows that haven't
                  been split yet and aren't split children themselves.
                  Sum of splits ≤ |parent|; residual stays on parent. */}
              {!detail.isScheduled
                && !(detail.note || "").includes("[Split into ")
                && !(detail.note || "").startsWith("Split from #") && (
                <div className={`rounded-2xl border ${theme.border} p-4`}>
                  <div className="flex items-center justify-between mb-2">
                    <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider flex items-center gap-1.5`}>
                      <Split className="w-3 h-3" /> Split transaction
                    </div>
                    {!splitDraft && (
                      <button type="button"
                        onClick={() => setSplitDraft([
                          { category: "Other", amount: "", note: "" },
                          { category: "Other", amount: "", note: "" },
                        ])}
                        className="text-xs font-semibold text-violet-500 flex items-center gap-1">
                        <Plus className="w-3 h-3" /> Split
                      </button>
                    )}
                  </div>
                  {!splitDraft ? (
                    <p className={`text-xs ${theme.textSubtle}`}>
                      Break this ${fmt(Math.abs(Number(detail.amount)))} charge into
                      multiple categories (e.g. groceries + household from a
                      single Target run). Any residual stays on this row.
                    </p>
                  ) : (
                    (() => {
                      const total = splitDraft.reduce((s, r) => s + (Number(r.amount) || 0), 0);
                      const parentAbs = Math.abs(Number(detail.amount));
                      const remaining = parentAbs - total;
                      const overflow = total > parentAbs + 0.001;
                      return (
                        <div className="space-y-2">
                          {splitTemplates.length > 0 && (
                            <div className="flex items-center gap-2">
                              <select
                                onChange={e => {
                                  const t = splitTemplates.find(t => String(t.id) === e.target.value);
                                  if (!t) return;
                                  const parent = Math.abs(Number(detail.amount));
                                  const lines = t.lines.map(l => ({
                                    category: l.category,
                                    amount: t.kind === "percent"
                                      ? (parent * (Number(l.percent) || 0) / 100).toFixed(2)
                                      : String(l.amount ?? ""),
                                    note: l.note || "",
                                  }));
                                  setSplitDraft(lines);
                                  e.target.value = "";
                                }}
                                className={`${inputCls} flex-1`} defaultValue="">
                                <option value="">Apply template…</option>
                                {splitTemplates.map(t => (
                                  <option key={t.id} value={t.id}>{t.name} ({t.kind})</option>
                                ))}
                              </select>
                            </div>
                          )}
                          {splitDraft.map((r, i) => (
                            <div key={i} className="flex gap-1.5">
                              <select value={r.category}
                                onChange={e => setSplitDraft(d => d.map((x, idx) => idx === i ? { ...x, category: e.target.value } : x))}
                                className={`${inputCls} flex-1`}>
                                {catList.map(c => <option key={c} value={c}>{c}</option>)}
                              </select>
                              <input type="number" step="0.01" placeholder="Amount"
                                value={r.amount}
                                onChange={e => setSplitDraft(d => d.map((x, idx) => idx === i ? { ...x, amount: e.target.value } : x))}
                                className={`${inputCls} w-24`} />
                              {splitDraft.length > 1 && (
                                <button type="button"
                                  onClick={() => setSplitDraft(d => d.filter((_, idx) => idx !== i))}
                                  className={`px-2 rounded-lg border ${theme.border} ${theme.hover}`}>
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          ))}
                          <button type="button"
                            onClick={() => setSplitDraft(d => [...d, { category: "Other", amount: "", note: "" }])}
                            className={`w-full py-1.5 rounded-lg text-xs font-semibold border ${theme.border} ${theme.hover} flex items-center justify-center gap-1`}>
                            <Plus className="w-3 h-3" /> Add row
                          </button>
                          <div className={`flex justify-between text-xs pt-1 border-t ${theme.border}`}>
                            <span className={theme.textSubtle}>Total / Parent</span>
                            <span className={`font-semibold ${overflow ? "text-rose-500" : ""}`}>
                              {fmt(total)} / {fmt(parentAbs)}
                            </span>
                          </div>
                          <div className={`flex justify-between text-xs`}>
                            <span className={theme.textSubtle}>Residual on parent</span>
                            <span className="font-semibold">{fmt(Math.max(0, remaining))}</span>
                          </div>
                          <div className="flex gap-2 pt-1">
                            <button type="button"
                              onClick={() => setSplitDraft(null)}
                              className={`flex-1 py-2 rounded-lg text-xs font-medium ${theme.textSubtle}`}>
                              Cancel
                            </button>
                            <button type="button"
                              disabled={splitSaving || overflow || total <= 0}
                              onClick={async () => {
                                setSplitSaving(true);
                                try {
                                  const splits = splitDraft
                                    .filter(r => Number(r.amount) > 0)
                                    .map(r => ({
                                      category: r.category,
                                      amount: Number(r.amount),
                                      note: r.note || undefined,
                                    }));
                                  await api.splitTransaction(detail.id, splits);
                                  toast?.(`Split into ${splits.length} rows`, "success");
                                  setSplitDraft(null);
                                  // Leave the detail sheet open — the
                                  // parent row still exists as a split
                                  // container; user might want to attach
                                  // a receipt or set a flag on it.
                                  refreshTxnMutation();
                                } catch (e) {
                                  toast?.("Failed: " + (e.message || ""), "error");
                                } finally { setSplitSaving(false); }
                              }}
                              className={`flex-1 py-2 rounded-lg text-xs font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-40`}>
                              {splitSaving ? "Splitting…" : "Save split"}
                            </button>
                          </div>
                          <button type="button"
                            onClick={async () => {
                              const validRows = splitDraft.filter(r => Number(r.amount) > 0);
                              if (validRows.length < 2) { toast?.("Need at least 2 lines", "warning"); return; }
                              const name = window.prompt("Name this template (e.g. Paycheck 60/40):");
                              if (!name || !name.trim()) return;
                              const kind = window.confirm("Save as percentages? OK = percent (rescales to any future amount) · Cancel = fixed amounts")
                                ? "percent" : "fixed";
                              try {
                                const total2 = validRows.reduce((s, r) => s + Number(r.amount), 0);
                                const lines = validRows.map(r => ({
                                  category: r.category,
                                  amount: kind === "fixed" ? Number(r.amount) : null,
                                  percent: kind === "percent" ? Number(((Number(r.amount) / total2) * 100).toFixed(2)) : null,
                                  note: r.note || null,
                                }));
                                await api.createSplitTemplate({ name: name.trim(), kind, lines });
                                setSplitTemplates(await api.listSplitTemplates());
                                toast?.(`Template "${name.trim()}" saved`, "success");
                              } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
                            }}
                            className={`w-full text-xs font-medium ${theme.textSubtle} hover:text-violet-500 py-1`}>
                            Save this as a template…
                          </button>
                        </div>
                      );
                    })()
                  )}
                </div>
              )}

              {/* Manual classification override — only offered on posted rows.
                  Scheduled rows are excluded from rollups anyway, so their
                  sign / transfer flag doesn't affect anything until adopted.
                  "Apply to all from this merchant" flips the write path from
                  the per-row classify endpoint to the merchant-scoped
                  reclassify endpoint, which also saves a forced_type rule
                  so every future Plaid sync agrees. */}
              {!detail.isScheduled && (() => {
                const current = detail.isTransfer
                  ? "transfer"
                  : Number(detail.amount) >= 0 ? "income" : "expense";
                const opts = [
                  { key: "income",   label: "Income",   activeCls: "text-violet-500 border-violet-500" },
                  { key: "expense",  label: "Expense",  activeCls: "text-rose-500 border-rose-500" },
                  { key: "transfer", label: "Transfer", activeCls: "text-sky-500 border-sky-500" },
                ];
                const setClass = async (kind) => {
                  if (kind === current) return;
                  try {
                    if (applyToMerchant) {
                      const res = await api.reclassifyMerchant(detail.merchant, kind);
                      toast?.(`Marked ${res.updated || 0} rows as ${kind} + rule saved`, "success");
                    } else {
                      await api.classifyTransaction(detail.id, kind);
                      toast?.(`Marked as ${kind}`, "success");
                    }
                    // Patch the open sheet's local view so the buttons
                    // reflect the new state without a re-open. Amount sign
                    // flips for income/expense to match the backend, which
                    // rewrites the sign on the row; is_transfer flips
                    // between transfer and non-transfer.
                    const nextAmount =
                      kind === "income"   ? Math.abs(Number(detail.amount)) :
                      kind === "expense"  ? -Math.abs(Number(detail.amount)) :
                                            Number(detail.amount);
                    setDetail({
                      ...detail,
                      amount: nextAmount,
                      isTransfer: kind === "transfer" ? 1 : 0,
                      transferGroupId: kind === "transfer" ? detail.transferGroupId : null,
                    });
                    refreshTxnMutation();
                  } catch (e) {
                    toast?.("Failed: " + (e.message || ""), "error");
                  }
                };
                return (
                  <div className={`rounded-2xl border ${theme.border} p-4`}>
                    <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-2`}>
                      Classification
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {opts.map(o => {
                        const active = o.key === current;
                        return (
                          <button key={o.key} type="button" onClick={() => setClass(o.key)}
                            className={`py-2 rounded-xl text-xs font-semibold border transition-colors ${
                              active ? `${o.activeCls} bg-transparent`
                                     : `${theme.border} ${theme.textSubtle} hover:${theme.hover}`
                            }`}>
                            {o.label}
                          </button>
                        );
                      })}
                    </div>
                    <label className="flex items-start gap-2 mt-2 cursor-pointer text-[11px]">
                      <input type="checkbox" checked={applyToMerchant}
                        onChange={e => setApplyToMerchant(e.target.checked)}
                        className="mt-0.5 accent-violet-500" />
                      <div>
                        <div className={theme.textMuted}>Apply to all from "{detail.merchant}"</div>
                        <div className={theme.textSubtle}>
                          Saves a rule so every future Plaid sync forces this classification too.
                        </div>
                      </div>
                    </label>
                    <p className={`text-[11px] ${theme.textSubtle} mt-2`}>
                      Override auto-classification if it's wrong. Switching to
                      Income / Expense flips the sign; Transfer excludes the
                      row from income + spending totals.
                    </p>
                  </div>
                );
              })()}

              {/* Deductible toggle — flags an individual transaction for
                  Schedule A even if its category has no tax schedule set.
                  Reads/writes the isDeductible boolean on the row. */}
              {!detail.isScheduled && (
                <div className={`rounded-2xl border ${theme.border} p-4 flex items-center justify-between gap-3`}>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">Tax deductible</div>
                    <div className={`text-[11px] ${theme.textSubtle}`}>
                      Include this transaction in the year-end tax summary PDF.
                    </div>
                  </div>
                  <Toggle checked={!!detail.isDeductible} darkMode={darkMode}
                    onChange={async (v) => {
                      try {
                        await api.updateTransaction(detail.id, { is_deductible: v });
                        setDetail({ ...detail, isDeductible: v });
                        toast?.(v ? "Marked deductible" : "Removed deductible", "success");
                        refreshTxnMutation();
                      } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
                    }} />
                </div>
              )}

              {detail.plaidItemId && (
                <p className={`text-xs ${theme.textSubtle} text-center`}>
                  This is a synced transaction. Deleting it here won't remove it from your bank.
                </p>
              )}

              {/* Schedule actions.
                  Non-scheduled rows: single (Copy & schedule) button —
                    make a future placeholder from this transaction.
                  Scheduled rows: BOTH buttons side-by-side —
                    (Copy & schedule)   (Mark Present)
                  followed by the delete row below (spans full width). */}
              <div className="flex gap-2">
                <button type="button"
                  onClick={() => {
                    setCopyFrom(detail);
                    setShowScheduleForm(true);
                    setDetail(null);
                  }}
                  className={`flex-1 py-2.5 rounded-xl text-sm font-medium border ${theme.border} ${theme.surface} text-indigo-500 hover:bg-indigo-500/10 flex items-center justify-center gap-2`}>
                  <Calendar className="w-4 h-4" /> Copy &amp; schedule
                </button>
                {!!detail.isScheduled && (
                  <button type="button"
                    onClick={async () => {
                      try {
                        await api.setTransactionScheduled(detail.id, false);
                        toast?.("Marked present", "success");
                        // Sheet stays open with the scheduled flag flipped
                        // so the user can also tweak flag / note / receipt
                        // right after adopting.
                        setDetail({ ...detail, isScheduled: false });
                        refreshTxnMutation();
                      } catch (e) {
                        toast?.("Failed: " + (e.message || ""), "error");
                      }
                    }}
                    className={`flex-1 py-2.5 rounded-xl text-sm font-medium border ${theme.border} ${theme.surface} text-violet-500 hover:bg-violet-500/10 flex items-center justify-center gap-2`}>
                    <Check className="w-4 h-4" /> Mark Present
                  </button>
                )}
              </div>

              {/* Exclude-from-budget-income toggle — only meaningful on
                  income (positive, non-transfer) rows. Lets you keep a
                  transaction like a tax refund or gift in the register
                  without letting it inflate the zero-based budget's
                  income bar. */}
              {Number(detail.amount) > 0 && !detail.isTransfer && (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" checked={!!detail.excludeFromBudgetIncome}
                    onChange={async e => {
                      const val = e.target.checked;
                      try {
                        await api.updateTransaction(detail.id, { exclude_from_budget_income: val });
                        setDetail({ ...detail, excludeFromBudgetIncome: val });
                        refreshTxnMutation();
                        toast?.(val ? "Excluded from budget income" : "Counted in budget income", "success");
                      } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
                    }}
                    className="w-4 h-4 accent-violet-500 mt-0.5" />
                  <div className="flex-1">
                    <div>Exclude from budget income</div>
                    <div className={`text-[10px] ${theme.textSubtle}`}>
                      Keeps this row in the register but drops it out of the master-period income total.
                    </div>
                  </div>
                </label>
              )}

              {/* Budget Expected Income — same class of toggle, but flips
                  the OPPOSITE way: include this in the budgets tab's
                  "Expected income" bar. Meaningful on any income row
                  (scheduled or arrived); adoption preserves the flag so
                  an adopted paycheck keeps counting. */}
              {Number(detail.amount) > 0 && !detail.isTransfer && (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" checked={!!detail.budgetExpectedIncome}
                    onChange={async e => {
                      const val = e.target.checked;
                      try {
                        await api.updateTransaction(detail.id, { budget_expected_income: val });
                        setDetail({ ...detail, budgetExpectedIncome: val });
                        refreshTxnMutation();
                        toast?.(val ? "Included in expected income" : "Removed from expected income", "success");
                      } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
                    }}
                    className="w-4 h-4 accent-violet-500 mt-0.5" />
                  <div className="flex-1">
                    <div className="flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-violet-500" /> Budget Expected Income
                    </div>
                    <div className={`text-[10px] ${theme.textSubtle}`}>
                      Adds this amount to the Budgets tab's expected-income
                      bar and the zero-based-budget slider's basis.
                    </div>
                  </div>
                </label>
              )}

              {/* Flag colour picker — filter your register at a glance */}
              <div>
                <div className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-2`}>Flag</div>
                <div className="flex items-center gap-2 flex-wrap">
                  {[null, "red", "orange", "amber", "emerald", "sky", "violet", "rose"].map(c => (
                    <button key={c || "none"} type="button"
                      onClick={async () => {
                        try {
                          await api.updateTransaction(detail.id, { flag_color: c });
                          toast?.(c ? `Flagged ${c}` : "Flag cleared", "success");
                          setDetail({ ...detail, flagColor: c });
                          refreshTxnMutation();
                        } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
                      }}
                      className={`w-7 h-7 rounded-full border-2 flex items-center justify-center ${
                        c ? `bg-${c}-500 border-${c}-600` : `${theme.surface} border-slate-400`
                      } ${detail.flagColor === c ? "ring-2 ring-offset-2 ring-violet-500" : ""}`}
                      aria-label={c || "no flag"}>
                      {!c && <span className="text-[10px]">×</span>}
                    </button>
                  ))}
                </div>
              </div>

              {/* Void toggle — Quicken parity. Voided rows stay visible
                  with a strikethrough but drop out of every aggregation. */}
              <motion.button whileTap={{ scale: 0.97 }}
                onClick={async () => {
                  try {
                    if (detail.voidedAt) {
                      await api.unvoidTransaction(detail.id);
                      toast?.("Transaction restored", "success");
                    } else {
                      if (!window.confirm(`Void "${detail.merchant}"? It'll stay visible but drop out of budgets, cashflow, and reports.`)) return;
                      await api.voidTransaction(detail.id);
                      toast?.("Transaction voided", "success");
                    }
                    // Toggle the local void state and stay open — the
                    // user often wants to add a note explaining the void
                    // right after flipping it.
                    setDetail({
                      ...detail,
                      voidedAt: detail.voidedAt ? null : new Date().toISOString(),
                    });
                    refreshTxnMutation();
                  } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
                }}
                className={`w-full py-3 rounded-xl text-sm font-semibold border ${theme.border} ${theme.surface} ${detail.voidedAt ? "text-emerald-500 hover:bg-emerald-500/10" : "text-amber-500 hover:bg-amber-500/10"} flex items-center justify-center gap-2`}>
                {detail.voidedAt ? "Restore (unvoid)" : "Void transaction"}
              </motion.button>

              <motion.button whileTap={{ scale: 0.97 }} onClick={deleteTransaction} disabled={deleting}
                className="w-full bg-rose-500 hover:bg-rose-600 text-white py-3 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60">
                <Trash2 className="w-4 h-4" />
                {deleting ? "Deleting…" : "Delete transaction"}
              </motion.button>
            </div>
          );
        })()}
      </Sheet>

      {/* Paystub editor — mounted whenever the user taps "Add detail" /
          "Edit" on an income row. Uses the transaction snapshot in
          `paystubEdit` for its initial state; refresh on save so the
          summary in the detail sheet updates in place. */}
      <PaystubSheet
        open={!!paystubEdit}
        onClose={() => setPaystubEdit(null)}
        transaction={paystubEdit}
        initial={paystubEdit?.paystub || null}
        accounts={accounts}
        theme={theme} darkMode={darkMode}
        toast={toast}
        onSaved={refreshTxnMutation}
      />

      {/* Schedule form — new scheduled row, or a copy-and-schedule seeded
          from `copyFrom`. Reused for both entry points. */}
      <ScheduleSheet
        open={showScheduleForm}
        onClose={() => { setShowScheduleForm(false); setCopyFrom(null); }}
        copyFrom={copyFrom}
        accounts={accounts}
        catList={catList}
        theme={theme} darkMode={darkMode}
        toast={toast}
        onSaved={() => { setShowScheduleForm(false); setCopyFrom(null); loadScheduled(); refreshTxnMutation(); }}
      />

      {/* Chain-delete prompt for recurring scheduled rows.
          Opens when the user hits Delete on a scheduled row whose
          chainCount > 1 (meaning the /scheduled endpoint collapsed
          N future occurrences into this single list item). Offers
          two actions: delete just this one (the next occurrence;
          backend rebinds children + re-spawns to keep horizon full),
          or delete the whole series (walks recurring_parent_id both
          directions and removes every row). */}
      <Sheet open={chainDeleteOpen}
        onClose={() => !deleting && setChainDeleteOpen(false)}
        title="Delete recurring scheduled transaction"
        theme={theme}>
        <div className="space-y-4">
          <div className={`text-sm ${theme.textMuted}`}>
            This is part of a recurring series — {detail?.chainCount || 0} occurrences
            are scheduled{detail?.recurringKind
              ? ` (${detail.recurringKind === "custom"
                   ? `every ${detail.recurringDays}d`
                   : detail.recurringKind})`
              : ""}.
            Pick one:
          </div>
          <button type="button"
            disabled={deleting}
            onClick={() => doChainDelete("one")}
            className={`w-full text-left p-3 rounded-xl border ${theme.border} ${theme.hover} disabled:opacity-60`}>
            <div className="font-semibold text-sm">Delete just this one</div>
            <div className={`text-xs ${theme.textSubtle} mt-0.5`}>
              Removes the next upcoming occurrence only. The series keeps running
              and a new future occurrence backfills the end of the chain.
            </div>
          </button>
          <button type="button"
            disabled={deleting}
            onClick={() => doChainDelete("chain")}
            className={`w-full text-left p-3 rounded-xl border-2 border-rose-500/40 bg-rose-500/5 ${theme.hover} disabled:opacity-60`}>
            <div className="font-semibold text-sm text-rose-500">Delete the whole series</div>
            <div className={`text-xs ${theme.textSubtle} mt-0.5`}>
              Removes all {detail?.chainCount || 0} scheduled occurrences and stops
              the recurrence entirely. Past rows already adopted by Plaid are
              NOT affected (they're real transactions, not scheduled).
            </div>
          </button>
          <button type="button"
            disabled={deleting}
            onClick={() => setChainDeleteOpen(false)}
            className={`w-full py-2 rounded-xl text-sm font-medium ${theme.textSubtle} disabled:opacity-60`}>
            Cancel
          </button>
        </div>
      </Sheet>
    </div>
  );
}

function DetailRow({ label, value, theme }) {
  return (
    <div className="flex items-center justify-between px-4 py-3">
      <span className={`text-sm ${theme.textSubtle}`}>{label}</span>
      <span className="text-sm font-medium text-right ml-3 break-words">{value}</span>
    </div>
  );
}

// ─── Paystub detail editor ────────────────────────────────────────────────────
// Attaches an itemised breakdown to a positive-amount transaction:
//   Earnings → Pre-Tax Deductions → Taxes → After-Tax Deductions → Deposits
//
// Section shapes are all identical rows of { name, category, amount } (deposits
// swap category for an optional accountId). We keep the sections orthogonal so
// the UI grid stays consistent; totals summed across sections give
// Gross → Net so the user gets a sanity check at the bottom.
//
// The whole payload is opaque to the backend (LONGTEXT JSON). If the user
// clears every row we PUT `null` to remove the attachment.
// Row shapes per section:
//   Earnings + Taxes: { name, category, amount }
//     — earnings come FROM the employer; taxes go OUT to a tax authority.
//     Neither routes to a Coinvane account.
//   Pre-Tax + Post-Tax deductions: { name, category, accountId?, amount }
//     — many deductions ARE the paycheck being split into another account
//     (401k, HSA, Roth, ESPP, savings sweep). accountId is optional; when
//     set, the amount is destined for that Coinvane account and the user
//     can see the split reflected across their book. Matches Quicken's
//     bracketed "[Account name]" rows in those sections.
//   Deposits: { accountId, memo, amount }
//     — always account-scoped by definition.
const EMPTY_ROW           = { name: "", category: "", amount: "" };
const EMPTY_DEDUCTION_ROW = { name: "", category: "", accountId: "", amount: "" };
const EMPTY_DEPOSIT       = { accountId: "", memo: "", amount: "" };
const emptyPaystub = () => ({
  companyName: "",
  memo: "",
  earnings: [{ ...EMPTY_ROW }],
  preTax:   [{ ...EMPTY_DEDUCTION_ROW }],
  taxes:    [{ ...EMPTY_ROW }],
  postTax:  [{ ...EMPTY_DEDUCTION_ROW }],
  deposits: [{ ...EMPTY_DEPOSIT }],
});
function normalizePaystub(p) {
  if (!p) return emptyPaystub();
  return {
    companyName: p.companyName || "",
    memo:        p.memo        || "",
    earnings:    (p.earnings || []).map(r => ({ ...EMPTY_ROW,           ...r })),
    preTax:      (p.preTax   || []).map(r => ({ ...EMPTY_DEDUCTION_ROW, ...r })),
    taxes:       (p.taxes    || []).map(r => ({ ...EMPTY_ROW,           ...r })),
    postTax:     (p.postTax  || []).map(r => ({ ...EMPTY_DEDUCTION_ROW, ...r })),
    deposits:    (p.deposits || []).map(r => ({ ...EMPTY_DEPOSIT,       ...r })),
  };
}
function sumRows(rows) {
  return (rows || []).reduce((s, r) => s + (Number(r.amount) || 0), 0);
}

function PaystubSheet({ open, onClose, transaction, initial, accounts, theme, darkMode, onSaved, toast }) {
  const [form, setForm] = useState(() => normalizePaystub(initial));
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  // Re-seed when the sheet opens for a different transaction, or when the
  // saved payload changes underneath us.
  useEffect(() => { if (open) setForm(normalizePaystub(initial)); }, [open, transaction?.id, initial]);

  const grossEarnings = sumRows(form.earnings);
  const preTaxTotal   = sumRows(form.preTax);
  const taxesTotal    = sumRows(form.taxes);
  const postTaxTotal  = sumRows(form.postTax);
  const depositsTotal = sumRows(form.deposits);
  const computedNet   = grossEarnings - preTaxTotal - taxesTotal - postTaxTotal;
  const inputCls = `w-full px-2.5 py-1.5 ${theme.inputBg} border ${theme.border} rounded-lg text-xs focus:outline-none focus:border-violet-500`;

  const setSection = (key, updater) =>
    setForm(f => ({ ...f, [key]: typeof updater === "function" ? updater(f[key]) : updater }));

  const addRow = (key) => setSection(key, rows => {
    let template;
    if (key === "deposits") template = EMPTY_DEPOSIT;
    else if (key === "preTax" || key === "postTax") template = EMPTY_DEDUCTION_ROW;
    else template = EMPTY_ROW;
    return [...rows, { ...template }];
  });
  const removeRow = (key, i) => setSection(key, rows => rows.filter((_, idx) => idx !== i));
  const patchRow  = (key, i, patch) => setSection(key,
    rows => rows.map((r, idx) => idx === i ? { ...r, ...patch } : r)
  );

  // Any row with a real amount counts as non-empty. Everything else (blank
  // name / zero amount rows) is treated as untouched scaffolding — that
  // way opening → closing without changing anything doesn't accidentally
  // save an empty-shell blob.
  const hasContent = (form.companyName || form.memo)
    || ["earnings","preTax","taxes","postTax","deposits"].some(k =>
      (form[k] || []).some(r => Number(r.amount) > 0)
    );

  const save = async () => {
    if (!transaction?.id) return;
    setSaving(true);
    try {
      // Strip fully-blank rows on save so we don't persist scaffolding.
      // Deduction rows keep accountId when set (pre/post-tax splits).
      const clean = (rows, kind = "line") => (rows || [])
        .filter(r =>
          Number(r.amount) > 0
          || (r.name && r.name.trim())
          || (kind === "deposit" && (r.accountId || r.memo))
          || (kind === "deduction" && r.accountId)
        )
        .map(r => {
          if (kind === "deposit") return {
            accountId: r.accountId ? Number(r.accountId) : null,
            memo: r.memo || "", amount: Number(r.amount) || 0,
          };
          if (kind === "deduction") return {
            name: r.name || "", category: r.category || "",
            accountId: r.accountId ? Number(r.accountId) : null,
            amount: Number(r.amount) || 0,
          };
          return { name: r.name || "", category: r.category || "", amount: Number(r.amount) || 0 };
        });
      const payload = hasContent ? {
        companyName: form.companyName || "",
        memo: form.memo || "",
        earnings: clean(form.earnings),
        preTax:   clean(form.preTax, "deduction"),
        taxes:    clean(form.taxes),
        postTax:  clean(form.postTax, "deduction"),
        deposits: clean(form.deposits, "deposit"),
      } : null;
      await api.savePaystub(transaction.id, payload);
      toast?.(payload ? "Paystub saved" : "Paystub cleared", "success");
      onSaved?.();
      onClose?.();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setSaving(false); }
  };

  const clearDetail = async () => {
    setConfirmClear(false);
    if (!transaction?.id) return;
    setSaving(true);
    try {
      await api.savePaystub(transaction.id, null);
      toast?.("Paystub cleared", "success");
      onSaved?.();
      onClose?.();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setSaving(false); }
  };

  // Section is defined at MODULE scope below (PaystubSection) — inlining it
  // here would create a new component identity on every render, which
  // unmounts + remounts every input on every keystroke and destroys focus.

  return (
    <>
      <Sheet open={open} onClose={onClose} title="Paystub detail" theme={theme}>
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Company</label>
              <input value={form.companyName}
                onChange={e => setForm({ ...form, companyName: e.target.value })}
                placeholder="Company name"
                className={inputCls} />
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Memo</label>
              <input value={form.memo}
                onChange={e => setForm({ ...form, memo: e.target.value })}
                placeholder="Reference / memo"
                className={inputCls} />
            </div>
          </div>

          <PaystubSection title="Earnings"             sectionKey="earnings" subtotal={grossEarnings}
            rows={form.earnings} accounts={accounts} theme={theme} inputCls={inputCls}
            onPatchRow={patchRow} onRemoveRow={removeRow} onAddRow={addRow} />
          <PaystubSection title="Pre-Tax Deductions"   sectionKey="preTax"   subtotal={preTaxTotal}   isDeduction
            rows={form.preTax} accounts={accounts} theme={theme} inputCls={inputCls}
            onPatchRow={patchRow} onRemoveRow={removeRow} onAddRow={addRow} />
          <PaystubSection title="Taxes"                sectionKey="taxes"    subtotal={taxesTotal}
            rows={form.taxes} accounts={accounts} theme={theme} inputCls={inputCls}
            onPatchRow={patchRow} onRemoveRow={removeRow} onAddRow={addRow} />
          <PaystubSection title="After-Tax Deductions" sectionKey="postTax"  subtotal={postTaxTotal}  isDeduction
            rows={form.postTax} accounts={accounts} theme={theme} inputCls={inputCls}
            onPatchRow={patchRow} onRemoveRow={removeRow} onAddRow={addRow} />
          <PaystubSection title="Deposit Accounts"     sectionKey="deposits" subtotal={depositsTotal} isDeposit
            rows={form.deposits} accounts={accounts} theme={theme} inputCls={inputCls}
            onPatchRow={patchRow} onRemoveRow={removeRow} onAddRow={addRow} />

          {/* Totals — matches Quicken's Net Pay / W2 Gross summary rows. */}
          <div className={`rounded-xl border ${theme.border} ${theme.surface} p-3 space-y-1`}>
            <div className="flex justify-between text-xs">
              <span className={theme.textSubtle}>Gross earnings</span>
              <span className="font-semibold">{fmt(grossEarnings)}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className={theme.textSubtle}>Total deductions</span>
              <span className="font-semibold text-rose-500">
                −{fmt(preTaxTotal + taxesTotal + postTaxTotal)}
              </span>
            </div>
            <div className={`flex justify-between text-sm pt-1 border-t ${theme.border}`}>
              <span className="font-semibold">Net pay (calculated)</span>
              <span className="font-bold text-emerald-500">{fmt(computedNet)}</span>
            </div>
            {Math.abs(computedNet - Number(transaction?.amount || 0)) > 0.02 && (
              <div className="text-[10px] text-amber-500 pt-1">
                Doesn't match this transaction's amount ({fmt(Number(transaction?.amount || 0))}).
                That's fine — some deposits go to other accounts, or an earning is missing.
              </div>
            )}
          </div>

          <div className="flex gap-2 pt-1">
            {initial && (
              <button type="button" onClick={() => setConfirmClear(true)}
                disabled={saving}
                className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border} text-rose-500 disabled:opacity-60`}>
                Clear
              </button>
            )}
            <motion.button whileTap={{ scale: 0.97 }} type="button"
              disabled={saving} onClick={save}
              className="flex-1 bg-violet-500 hover:bg-violet-600 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60">
              {saving ? "Saving…" : "Save"}
            </motion.button>
          </div>
        </div>
      </Sheet>
      <ConfirmDialog
        open={confirmClear}
        onCancel={() => setConfirmClear(false)}
        onConfirm={clearDetail}
        theme={theme} darkMode={darkMode}
        title="Clear paystub detail?"
        message="The transaction row itself will stay — just the itemised breakdown is removed."
        confirmLabel="Clear"
      />
    </>
  );
}

// Renders one section of the paystub editor. Defined at MODULE scope
// (not inline inside PaystubSheet) because inline component definitions
// get a NEW function identity on every parent render — React's
// reconciler sees "different component type" and unmounts + remounts
// the entire subtree on every keystroke, destroying input focus. This
// was the "can only type one character" bug users reported.
//
// Modes:
//   isDeposit    → account is the primary field (no category)
//   isDeduction  → account is OPTIONAL alongside category (splits paycheck
//                  into a specific account, e.g. 401k, HSA, savings sweep)
//   otherwise    → free-text category only

function PaystubSection({
  title, sectionKey, subtotal, rows = [], accounts = [],
  theme, inputCls, isDeposit, isDeduction,
  onPatchRow, onRemoveRow, onAddRow,
}) {
  const gridCls = isDeduction
    ? "grid grid-cols-[1fr_1fr_1fr_90px_28px] gap-1.5 items-center"
    : "grid grid-cols-[1fr_1fr_90px_28px] gap-1.5 items-center";
  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider`}>
          {title}
        </div>
        {subtotal !== undefined && (
          <div className={`text-[11px] font-semibold`}>{fmt(subtotal)}</div>
        )}
      </div>
      <div className="space-y-1.5">
        {rows.map((r, i) => (
          <div key={i} className={gridCls}>
            <input
              value={r.name}
              onChange={e => onPatchRow(sectionKey, i, { name: e.target.value })}
              placeholder={isDeposit ? "Memo" : "Name (optional)"}
              className={inputCls}
            />
            {isDeposit ? (
              <select
                value={r.accountId || ""}
                onChange={e => onPatchRow(sectionKey, i, { accountId: e.target.value })}
                className={inputCls}>
                <option value="">— Account (optional) —</option>
                {accounts.map(a =>
                  <option key={a.id} value={a.id}>{a.name}</option>
                )}
              </select>
            ) : (
              <input
                value={r.category}
                onChange={e => onPatchRow(sectionKey, i, { category: e.target.value })}
                placeholder="Category (optional)"
                className={inputCls}
              />
            )}
            {isDeduction && (
              <select
                value={r.accountId || ""}
                onChange={e => onPatchRow(sectionKey, i, { accountId: e.target.value })}
                title="Optionally route this deduction into a specific account"
                className={inputCls}>
                <option value="">→ Account (optional)</option>
                {accounts.map(a =>
                  <option key={a.id} value={a.id}>{a.name}</option>
                )}
              </select>
            )}
            <input
              type="number" step="0.01" min="0"
              value={r.amount}
              onChange={e => onPatchRow(sectionKey, i, { amount: e.target.value })}
              placeholder="0.00"
              className={`${inputCls} text-right`}
            />
            <button type="button" onClick={() => onRemoveRow(sectionKey, i)}
              title="Remove row"
              className={`p-1 rounded-md ${theme.textSubtle} hover:text-rose-500`}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
      <button type="button" onClick={() => onAddRow(sectionKey)}
        className="mt-1.5 text-[11px] font-semibold text-violet-500 flex items-center gap-1">
        <Plus className="w-3 h-3" /> Add {isDeposit ? "deposit" : "line"}
      </button>
    </div>
  );
}

// ─── Schedule sheet ───────────────────────────────────────────────────────────
// Create-a-scheduled-transaction form. Handles both fresh schedules ("Schedule
// an upcoming paycheck") and copy-and-schedule (right-click / detail-sheet
// action → prefills from an existing transaction so the user only has to
// pick a future date). Both entry points route through the same submit path.
function ScheduleSheet({ open, onClose, copyFrom, accounts, catList, theme, darkMode, toast, onSaved }) {
  const today = todayLocal();
  const initial = () => copyFrom
    ? {
        date: today, // future date is the whole point — never keep the source's date
        merchant: copyFrom.merchant || "",
        amount: String(Math.abs(Number(copyFrom.amount) || 0)),
        category: copyFrom.category || "Other",
        account_id: copyFrom.accountId ? String(copyFrom.accountId) : "",
        note: copyFrom.note || "",
        sign: Number(copyFrom.amount) >= 0 ? "in" : "out",
        budget_expected: !!copyFrom.budgetExpectedIncome,
        recurring_kind: copyFrom.recurringKind || "none",
        recurring_days: copyFrom.recurringDays || "",
      }
    : {
        date: today, merchant: "", amount: "", category: "Other",
        account_id: "", note: "", sign: "in",
        budget_expected: false, recurring_kind: "none", recurring_days: "",
      };
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  // Re-seed when the sheet opens (may be for a fresh entry OR a copy).
  useEffect(() => { if (open) setForm(initial()); /* eslint-disable-next-line */ }, [open, copyFrom?.id]);

  const inputCls = `w-full px-3 py-2.5 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  const submit = async (e) => {
    e.preventDefault();
    if (!form.merchant || !form.amount) {
      toast?.("Merchant and amount required", "error");
      return;
    }
    setSaving(true);
    try {
      const raw = Number(form.amount);
      if (!Number.isFinite(raw) || raw <= 0) {
        toast?.("Amount must be positive", "error");
        return;
      }
      const signed = form.sign === "in" ? raw : -raw;
      // Recurring: "custom" needs a positive day count. Everything else
      // ignores recurring_days server-side.
      const kind = form.recurring_kind || "none";
      const rdays = kind === "custom" ? Number(form.recurring_days) || 0 : null;
      if (kind === "custom" && !(rdays > 0)) {
        toast?.("Custom recurrence needs a day count", "error");
        return;
      }
      await api.createScheduledTransaction({
        date: form.date,
        merchant: form.merchant.trim(),
        category: form.category || "Other",
        amount: signed,
        accountId: form.account_id || null,
        note: form.note || null,
        // Income-only flags. Backend still accepts them on expense rows,
        // but they don't do anything for expenses so we only send them for
        // scheduled income.
        budget_expected_income: form.sign === "in" ? !!form.budget_expected : false,
        recurring_kind: kind,
        recurring_days: rdays,
      });
      toast?.("Scheduled", "success");
      onSaved?.();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setSaving(false); }
  };

  return (
    <Sheet open={open} onClose={onClose}
      title={copyFrom ? `Schedule (copy of "${copyFrom.merchant}")` : "Schedule transaction"}
      theme={theme}>
      <form onSubmit={submit} className="space-y-3">
        {/* In / Out toggle — same UX as Add Transaction. Scheduled income
            (in) is what most users will pick; keeping the toggle lets
            them also schedule a known upcoming bill if they want. */}
        <div className={`flex p-1 rounded-xl ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
          {[
            { id: "in", label: "Income" },
            { id: "out", label: "Expense" },
          ].map(o => (
            <button type="button" key={o.id}
              onClick={() => setForm({ ...form, sign: o.id })}
              className={`flex-1 py-2 rounded-lg text-sm font-semibold transition ${
                form.sign === o.id
                  ? (darkMode ? "bg-slate-900 shadow text-violet-400" : "bg-white shadow text-violet-600")
                  : theme.textMuted
              }`}>
              {o.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Expected date</label>
            <input type="date" required value={form.date}
              onChange={e => setForm({ ...form, date: e.target.value })}
              className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Amount</label>
            <input type="number" step="0.01" min="0.01" required
              value={form.amount}
              onChange={e => setForm({ ...form, amount: e.target.value })}
              placeholder="0.00" className={inputCls} />
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Merchant / source</label>
          <input required value={form.merchant}
            onChange={e => setForm({ ...form, merchant: e.target.value })}
            placeholder="Merchant or source name" className={inputCls} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Category</label>
            <select value={form.category}
              onChange={e => setForm({ ...form, category: e.target.value })}
              className={inputCls}>
              {catList.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Account</label>
            <select value={form.account_id}
              onChange={e => setForm({ ...form, account_id: e.target.value })}
              className={inputCls}>
              <option value="">— None —</option>
              {accounts.map(a =>
                <option key={a.id} value={a.id}>
                  {a.name}{a.institution ? ` · ${a.institution}` : ""}
                </option>
              )}
            </select>
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Note (optional)</label>
          <input value={form.note}
            onChange={e => setForm({ ...form, note: e.target.value })}
            className={inputCls} />
        </div>

        {/* Repeat cadence — one row for both income and expense scheduled
            transactions. "None" is a one-off; anything else spawns the
            next occurrence when Plaid adopts this one (or nightly via the
            worker). Custom asks for a day count. */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Repeat</label>
            <select value={form.recurring_kind}
              onChange={e => setForm({ ...form, recurring_kind: e.target.value })}
              className={inputCls}>
              <option value="none">Doesn't repeat</option>
              <option value="weekly">Weekly</option>
              <option value="biweekly">Every 2 weeks</option>
              <option value="semimonthly">1st & 15th</option>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
              <option value="custom">Every N days</option>
            </select>
          </div>
          {form.recurring_kind === "custom" && (
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Days</label>
              <input type="number" min="1" step="1"
                value={form.recurring_days}
                onChange={e => setForm({ ...form, recurring_days: e.target.value })}
                placeholder="e.g. 10" className={inputCls} />
            </div>
          )}
        </div>

        {/* Budget Expected Income — income-only ticker. When set, this
            scheduled row's amount counts toward the Budgets tab's
            "Expected income" bar and the zero-based-budget slider's
            basis for the current period. */}
        {form.sign === "in" && (
          <label className={`flex items-start gap-2 p-3 rounded-xl border ${theme.border} cursor-pointer ${form.budget_expected ? "bg-violet-500/5 border-violet-500/40" : ""}`}>
            <input type="checkbox" checked={!!form.budget_expected}
              onChange={e => setForm({ ...form, budget_expected: e.target.checked })}
              className="mt-0.5 accent-violet-500" />
            <div className="flex-1">
              <div className="text-sm font-semibold text-violet-500 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" /> Budget Expected Income
              </div>
              <div className={`text-[11px] ${theme.textSubtle} mt-0.5`}>
                Include this in the Budgets tab's expected-income bar and
                the zero-based slider's basis. Great for salaried paychecks.
              </div>
            </div>
          </label>
        )}

        <p className={`text-[11px] ${theme.textSubtle}`}>
          Scheduled rows don't affect your budget or income totals. When your
          bank reports a matching transaction (same account, within $5, within
          3 days), this scheduled row is adopted in place and the pill
          disappears automatically. You can also mark it as arrived manually
          from its detail view.
        </p>
        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>
            Cancel
          </button>
          <motion.button whileTap={{ scale: 0.97 }} type="submit" disabled={saving}
            className="flex-1 bg-violet-500 hover:bg-violet-600 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60">
            {saving ? "Scheduling…" : "Schedule"}
          </motion.button>
        </div>
      </form>
    </Sheet>
  );
}

export { TransactionsTab };
