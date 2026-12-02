// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Accounts feature - the Accounts tab + its two sheets.
//
// In source order:
//   ReconcileSheet    Quicken-style statement reconciliation. Two-phase
//                     flow: statement date + ending balance opens a
//                     DRAFT, user ticks transactions until difference
//                     is zero, finalize. Finalized recs are immutable
//                     and stamp reconciliation_id on every cleared
//                     txn so a future reconciliation can't re-tick them.
//   AccountsTab       main tab. Plaid-linked + manual accounts, cash
//                     flow summary, net-worth history, per-account
//                     actions (sync / disconnect / reconcile / edit /
//                     delete). Also mounts AssetsPanel (via import).
//   EditAccountSheet  rename / change balance / subtype / business
//                     flag. Loans force balance = -Math.abs(input)
//                     on write (see CLAUDE.md load-bearing rules).
//
// Public export: AccountsTab (sole external consumer: Shell).

import React, { useState, useEffect, useMemo, useCallback } from "react";
import { motion } from "framer-motion";
import {
  TrendingUp, RefreshCw, Wallet, CreditCard, Building2,
  Check, CheckCircle2, Plus, Target,
} from "lucide-react";
import { useAuth } from "../hooks/useAuth.js";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import { useToast, ConfirmDialog } from "../components/overlays.jsx";
import {
  fmt, fmtCadence, fmtPeriodLabel, getBudgetPeriods,
} from "../utils/format.js";
import { Sheet } from "../components/Sheet.jsx";
import { AssetsPanel } from "./assets.jsx";
import { PlaidLinkButton } from "../components/PlaidLinkButton.jsx";

// ─── Reconciliation Sheet ─────────────────────────────────────────────────────
// Quicken-style statement match. Two-phase flow:
//   1. User enters statement date + ending balance → we open a draft
//   2. User ticks off transactions until "difference" hits zero, then finalizes
// Finalized reconciliations are immutable and stamp reconciliation_id on
// every cleared transaction so a future reconciliation can't re-tick them.
function ReconcileSheet({ open, onClose, account, theme, darkMode, toast, onFinalize }) {
  const [phase, setPhase] = useState("start"); // "start" | "draft" | "locked"
  const [statementDate, setStatementDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [endingBalance, setEndingBalance] = useState("");
  const [rec, setRec] = useState(null);
  const [saving, setSaving] = useState(false);
  const [finalizing, setFinalizing] = useState(false);

  // Reset on open/close
  useEffect(() => {
    if (!open) {
      setPhase("start"); setRec(null);
      setEndingBalance(""); setStatementDate(new Date().toISOString().slice(0, 10));
    }
  }, [open]);

  const loadDraft = useCallback(async (id) => {
    try { const data = await api.getReconciliation(id); setRec(data); }
    catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  }, [toast]);

  const startPass = async (e) => {
    e.preventDefault();
    if (!account?.id) return;
    const bal = Number(endingBalance);
    if (!Number.isFinite(bal)) { toast?.("Enter a valid ending balance", "error"); return; }
    setSaving(true);
    try {
      const { id } = await api.startReconciliation({
        account_id: account.id,
        statement_date: statementDate,
        statement_ending_balance: bal,
      });
      await loadDraft(id);
      setPhase("draft");
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };

  const toggleTxn = async (txn) => {
    if (!rec) return;
    try {
      await api.toggleReconciliationTxn(rec.id, txn.id, !txn.cleared);
      await loadDraft(rec.id);
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const finalize = async () => {
    if (!rec) return;
    setFinalizing(true);
    try {
      await api.finalizeReconciliation(rec.id);
      toast?.("Reconciled and locked", "success");
      setPhase("locked");
      onFinalize?.();
      onClose();
    } catch (e) {
      toast?.(e.message || "Not balanced yet", "error");
    } finally { setFinalizing(false); }
  };

  const cancelDraft = async () => {
    if (!rec) { onClose(); return; }
    if (!window.confirm("Discard this reconciliation? Any cleared checkmarks will be cleared.")) return;
    try { await api.deleteReconciliation(rec.id); }
    catch (e) { toast?.("Failed to discard: " + (e.message || ""), "error"); }
    onClose();
  };

  const inputCls = `w-full px-3 py-2.5 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  const diffZero = rec && Math.abs(Number(rec.difference)) < 0.005;

  return (
    <Sheet open={open} onClose={onClose} title={account ? `Reconcile — ${account.name}` : "Reconcile"} theme={theme}>
      {phase === "start" && (
        <form onSubmit={startPass} className="space-y-3">
          <p className={`text-xs ${theme.textSubtle}`}>
            Enter the ending balance from your latest bank / card statement, then tick
            off each transaction that appears on the statement. When the difference
            hits zero, finalize to lock the pass.
          </p>
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Statement date</label>
            <input type="date" value={statementDate}
              onChange={e => setStatementDate(e.target.value)} className={inputCls} required />
          </div>
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Ending balance on statement</label>
            <input type="number" step="0.01" inputMode="decimal" value={endingBalance}
              onChange={e => setEndingBalance(e.target.value)} placeholder="0.00" className={inputCls} required />
          </div>
          <button type="submit" disabled={saving}
            className="w-full py-2.5 rounded-xl bg-violet-500 text-white font-semibold text-sm disabled:opacity-60">
            {saving ? "Starting…" : "Start reconciliation"}
          </button>
        </form>
      )}

      {phase === "draft" && rec && (
        <div className="space-y-3">
          <div className={`rounded-2xl border ${theme.border} p-3 grid grid-cols-3 gap-2 text-center`}>
            <div>
              <div className={`text-[10px] ${theme.textSubtle} uppercase tracking-wider`}>Statement</div>
              <div className="text-sm font-semibold">{fmt(rec.statementEndingBalance)}</div>
            </div>
            <div>
              <div className={`text-[10px] ${theme.textSubtle} uppercase tracking-wider`}>Cleared</div>
              <div className="text-sm font-semibold">{fmt(Number(rec.startingBalance) + Number(rec.clearedTotal))}</div>
            </div>
            <div>
              <div className={`text-[10px] ${theme.textSubtle} uppercase tracking-wider`}>Difference</div>
              <div className={`text-sm font-bold ${diffZero ? "text-emerald-500" : "text-rose-500"}`}>
                {rec.difference >= 0 ? "+" : "−"}{fmt(Math.abs(rec.difference))}
              </div>
            </div>
          </div>

          <div className={`rounded-2xl border ${theme.border} max-h-96 overflow-y-auto divide-y ${theme.divide}`}>
            {rec.transactions.length === 0 && (
              <div className={`p-6 text-center text-xs ${theme.textSubtle}`}>
                No unreconciled transactions on or before {rec.statementDate}.
              </div>
            )}
            {rec.transactions.map(t => (
              <button key={t.id} type="button" onClick={() => toggleTxn(t)}
                className={`w-full flex items-center gap-3 p-3 text-left ${theme.hover} transition-colors`}>
                <div className={`w-5 h-5 rounded border-2 flex-shrink-0 flex items-center justify-center ${t.cleared ? "bg-violet-500 border-violet-500" : theme.border}`}>
                  {t.cleared && <Check className="w-3.5 h-3.5 text-white" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium truncate">{t.merchant}</div>
                  <div className={`text-[11px] ${theme.textSubtle}`}>{String(t.date).slice(0, 10)} · {t.category}{t.pending ? " · Pending" : ""}</div>
                </div>
                <div className={`text-sm font-semibold ${Number(t.amount) >= 0 ? "text-emerald-500" : ""}`}>
                  {Number(t.amount) >= 0 ? "+" : "−"}{fmt(Math.abs(Number(t.amount)))}
                </div>
              </button>
            ))}
          </div>

          <div className="flex gap-2">
            <button type="button" onClick={cancelDraft}
              className={`flex-1 py-2.5 rounded-xl border ${theme.border} text-sm font-medium ${theme.textSubtle} hover:text-rose-500`}>
              Discard
            </button>
            <button type="button" onClick={finalize} disabled={!diffZero || finalizing}
              className="flex-1 py-2.5 rounded-xl bg-violet-500 text-white text-sm font-semibold disabled:opacity-40">
              {finalizing ? "Locking…" : diffZero ? "Finalize" : "Not balanced"}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

// ─── Accounts Tab ─────────────────────────────────────────────────────────────
function AccountsTab({ theme, darkMode, toast }) {
  // refreshAll is still needed here for the four Plaid / cascading-
  // delete call sites below. The two clean mutations (create + edit
  // manual account) use narrower refreshers — see per-site comments.
  const {
    accounts, refreshAll,
    refreshAccounts, refreshSummary, refreshAssets,
  } = useData();
  const { user: _accUser } = useAuth();
  const plaidEnabled = !(_accUser && _accUser.plaid_enabled === false);
  const [syncing, setSyncing] = useState(false);
  const [items, setItems] = useState([]);
  const [removingId, setRemovingId] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ name: "", type: "cash", subtype: "", balance: "", institution: "", link_asset_id: "", is_business: false });
  const [adding, setAdding] = useState(false);
  const [reconAccount, setReconAccount] = useState(null);
  const [editingAccount, setEditingAccount] = useState(null);
  const [linkableAssets, setLinkableAssets] = useState([]);

  // Assets available to link when creating a loan account (car, boat, etc.
  // that don't already have a loan attached).
  useEffect(() => {
    if (!showAdd) return;
    api.listAssets()
      .then(list => setLinkableAssets(list.filter(a => !a.loanAccountId)))
      .catch(() => setLinkableAssets([]));
  }, [showAdd]);

  const loadItems = useCallback(async () => {
    try { setItems(await api.listPlaidItems()); } catch {}
  }, []);
  useEffect(() => { loadItems(); }, [loadItems]);

  const sync = async () => {
    setSyncing(true);
    try { await api.syncPlaid(); setTimeout(() => { refreshAll(); loadItems(); }, 2000); toast?.("Accounts synced", "success"); }
    catch { toast?.("Sync failed", "error"); }
    finally { setSyncing(false); }
  };

  const removeItem = async (item) => {
    if (!window.confirm(`Disconnect ${item.institutionName || "this bank"}? Accounts and transactions from it will be removed.`)) return;
    setRemovingId(item.id);
    try {
      await api.deletePlaidItem(item.id);
      toast?.("Bank disconnected", "success");
      await loadItems(); await refreshAll();
    } catch (e) {
      toast?.("Failed to disconnect: " + (e.message || ""), "error");
    } finally { setRemovingId(null); }
  };

  const submitAdd = async (e) => {
    e.preventDefault();
    setAdding(true);
    try {
      await api.createAccount({
        name: addForm.name.trim(),
        type: addForm.type,
        subtype: addForm.subtype.trim() || undefined,
        balance: Number(addForm.balance) || 0,
        institution: addForm.institution.trim() || undefined,
        is_business: !!addForm.is_business,
        link_asset_id: addForm.type === "loan" && addForm.link_asset_id
          ? Number(addForm.link_asset_id) : undefined,
      });
      toast?.("Account added", "success");
      setShowAdd(false);
      setAddForm({ name: "", type: "cash", subtype: "", balance: "", institution: "", link_asset_id: "", is_business: false });
      // Narrow refresh — a brand-new account has no transactions yet.
      // Accounts list changes (new row), net worth changes (balance),
      // and if the form linked a loan-type account to an asset the
      // asset's loanAccountId backref changes too.
      refreshAccounts(); refreshSummary(); refreshAssets();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setAdding(false); }
  };

  const removeAccount = async (acc) => {
    if (acc.plaidItemId) {
      toast?.("Plaid-linked accounts must be disconnected via Connected Banks", "warning");
      return;
    }
    if (!window.confirm(`Delete ${acc.name}? Its transactions will be unlinked.`)) return;
    try { await api.deleteAccount(acc.id); refreshAll(); toast?.("Account deleted", "success"); }
    catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const inputCls = `w-full px-3 py-2.5 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  const typeStyle = {
    cash:       { label: "Cash",       light: "bg-emerald-100 text-emerald-700", dark: "bg-emerald-500/20 text-emerald-400", icon: Wallet      },
    credit:     { label: "Credit",     light: "bg-rose-100 text-rose-700",       dark: "bg-rose-500/20 text-rose-400",       icon: CreditCard  },
    investment: { label: "Investment", light: "bg-sky-100 text-sky-700",         dark: "bg-sky-500/20 text-sky-400",         icon: TrendingUp  },
    loan:       { label: "Loan",       light: "bg-amber-100 text-amber-700",     dark: "bg-amber-500/20 text-amber-400",     icon: Building2   },
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          {plaidEnabled && (
            <motion.button whileTap={{ scale: 0.97 }} onClick={sync} disabled={syncing}
              className={`flex items-center gap-2 px-4 py-2 ${theme.surface} border ${theme.border} rounded-xl text-sm font-medium disabled:opacity-50`}>
              <RefreshCw className={`w-4 h-4 ${syncing ? "animate-spin" : ""}`} /> Sync
            </motion.button>
          )}
          <motion.button whileTap={{ scale: 0.97 }} onClick={() => setShowAdd(true)}
            className={`flex items-center gap-1.5 px-4 py-2 ${theme.surface} border ${theme.border} rounded-xl text-sm font-medium`}>
            <Plus className="w-4 h-4" /> Add Manual
          </motion.button>
        </div>
        <PlaidLinkButton onSuccess={() => { refreshAll(); loadItems(); }} />
      </div>

      {/* Connected banks */}
      {items.length > 0 && (
        <div className={`${theme.surface} rounded-2xl border ${theme.border} overflow-hidden`}>
          <div className={`px-5 py-3.5 border-b ${theme.border} flex items-center justify-between`}>
            <h3 className="font-semibold text-sm">Connected Banks ({items.length})</h3>
          </div>
          <div className={`divide-y ${theme.divide}`}>
            {items.map(item => (
              <div key={item.id} className="flex items-center justify-between px-5 py-3.5">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-emerald-100 dark:bg-emerald-500/20 flex items-center justify-center flex-shrink-0">
                    <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-medium text-sm truncate private-name" tabIndex={0}>{item.institutionName || "Bank"}</div>
                    <div className={`text-xs ${theme.textSubtle}`}>
                      {item.lastSyncAt
                        ? `Last sync ${new Date(item.lastSyncAt).toLocaleString()}`
                        : "Not yet synced"}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => removeItem(item)}
                  disabled={removingId === item.id}
                  className={`text-xs font-medium px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 ${
                    darkMode ? "text-rose-400 hover:bg-rose-500/10" : "text-rose-600 hover:bg-rose-50"
                  }`}
                >
                  {removingId === item.id ? "Removing…" : "Disconnect"}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="grid md:grid-cols-2 gap-4">
        {accounts.map(a => {
          const s = typeStyle[a.type] || typeStyle.cash;
          const AIcon = s.icon;
          return (
            <motion.div key={a.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
              className={`${theme.surface} rounded-2xl border ${theme.border} p-5`}>
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${darkMode ? s.dark : s.light}`}>
                    <AIcon className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="font-semibold text-sm private-name" tabIndex={0}>{a.name}</div>
                    <div className={`text-xs ${theme.textSubtle} private-name`} tabIndex={0}>{a.institution || "Manual"}</div>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <span className={`text-xs px-2 py-1 rounded-full font-medium ${darkMode ? s.dark : s.light}`}>{s.label}</span>
                  {!a.plaidItemId && (
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${darkMode ? "bg-slate-700 text-slate-300" : "bg-slate-100 text-slate-600"}`}>
                      Manual
                    </span>
                  )}
                </div>
              </div>
              <div className={`text-2xl font-bold private-amount ${Number(a.balance) < 0 ? "text-rose-500" : ""}`} tabIndex={0}>
                {fmt(Math.abs(Number(a.balance)))}
              </div>
              <div className="flex items-center justify-between mt-2">
                {a.lastSyncAt ? (
                  <div className={`text-xs ${theme.textSubtle} flex items-center gap-1`}>
                    <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                    Synced {new Date(a.lastSyncAt).toLocaleString()}
                  </div>
                ) : <div />}
                <div className="flex items-center gap-3">
                  {(a.type === "cash" || a.type === "credit") && (
                    <button onClick={() => setReconAccount(a)}
                      className={`text-xs ${theme.textSubtle} hover:text-violet-500 transition-colors`}>
                      Reconcile
                    </button>
                  )}
                  {!a.plaidItemId && (
                    <button onClick={() => setEditingAccount(a)}
                      className={`text-xs ${theme.textSubtle} hover:text-violet-500 transition-colors`}>
                      Edit
                    </button>
                  )}
                  {!a.plaidItemId && (
                    <button onClick={() => removeAccount(a)}
                      className={`text-xs ${theme.textSubtle} hover:text-rose-500 transition-colors`}>
                      Delete
                    </button>
                  )}
                </div>
              </div>
            </motion.div>
          );
        })}
        {accounts.length === 0 && (
          <div className={`md:col-span-2 border-2 border-dashed ${darkMode ? "border-slate-700" : "border-slate-300"} rounded-2xl p-12 text-center`}>
            <Wallet className={`w-12 h-12 ${theme.textSubtle} mx-auto mb-3`} />
            <p className={`${theme.textMuted} mb-4`}>No accounts yet.</p>
            <div className="flex items-center justify-center gap-2">
              <PlaidLinkButton onSuccess={refreshAll} />
              <motion.button whileTap={{ scale: 0.97 }} onClick={() => setShowAdd(true)}
                className={`flex items-center gap-1.5 px-4 py-2.5 ${theme.surface} border ${theme.border} rounded-xl text-sm font-medium`}>
                <Plus className="w-4 h-4" /> Add Manually
              </motion.button>
            </div>
          </div>
        )}
      </div>

      {/* Assets & valuables */}
      {/* Narrow refresh — asset mutations only affect the assets table
          and net worth. No cascade to transactions / budgets / etc. */}
      <AssetsPanel theme={theme} darkMode={darkMode} toast={toast}
        onChange={() => { refreshAssets(); refreshSummary(); }} />

      {/* Add manual account sheet */}
      <Sheet open={showAdd} onClose={() => setShowAdd(false)} title="Add Manual Account" theme={theme}>
        <form onSubmit={submitAdd} className="space-y-3">
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Account Name</label>
            <input required value={addForm.name} onChange={e => setAddForm({ ...addForm, name: e.target.value })}
              placeholder="My Checking" className={inputCls} />
          </div>
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Institution</label>
            <input value={addForm.institution} onChange={e => setAddForm({ ...addForm, institution: e.target.value })}
              placeholder="Bank or institution name" className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Type</label>
              <select value={addForm.type} onChange={e => setAddForm({ ...addForm, type: e.target.value })}
                className={inputCls}>
                <option value="cash">Cash / Checking / Savings</option>
                <option value="credit">Credit Card</option>
                <option value="investment">Investment</option>
                <option value="loan">Loan</option>
              </select>
            </div>
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>
                {addForm.type === "loan" ? "Amount owed" : "Balance"}
              </label>
              <input type="number" step="0.01" min="0" required value={addForm.balance}
                onChange={e => setAddForm({ ...addForm, balance: e.target.value })}
                placeholder="0.00" className={inputCls} />
              {addForm.type === "loan" && (
                <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
                  Enter what you owe as a positive number — stored as a negative behind the scenes so it correctly reduces your net worth.
                </div>
              )}
            </div>
          </div>
          {/* Subtype dropdown appears only when the base type supports one.
              Retirement / HSA / 529 for investments; HELOC for credit;
              property for cash-shaped or investment (owner-occupied /
              rental). Type = loan doesn't get a subtype in this form. */}
          {(addForm.type === "investment" || addForm.type === "credit"
            || addForm.type === "cash") && (
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>
                Subtype (optional)
              </label>
              <select value={addForm.subtype}
                onChange={e => setAddForm({ ...addForm, subtype: e.target.value })} className={inputCls}>
                <option value="">— none —</option>
                {addForm.type === "investment" && (<>
                  <option value="retirement">Retirement (401k / IRA / Roth / SEP / 403b)</option>
                  <option value="hsa">HSA — health savings</option>
                  <option value="529">529 — education savings</option>
                  <option value="property">Real estate / property</option>
                </>)}
                {addForm.type === "credit" && <option value="heloc">HELOC — home equity line of credit</option>}
                {addForm.type === "cash" && <option value="property">Real estate / property</option>}
              </select>
              <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
                Retirement / HSA / 529 carry tax-advantaged treatment; HELOC + property are display + reporting labels.
              </div>
            </div>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!addForm.is_business}
              onChange={e => setAddForm({ ...addForm, is_business: e.target.checked })}
              className="w-4 h-4 accent-violet-500" />
            <span>Business account (Schedule C activity)</span>
          </label>
          {addForm.type === "loan" && (
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>
                Backing asset (optional)
              </label>
              {linkableAssets.length === 0 ? (
                <div className={`text-xs ${theme.textSubtle} px-3 py-2 border ${theme.border} rounded-xl`}>
                  No unlinked assets. Add one under Assets & valuables to pair this loan with a car, boat, or property.
                </div>
              ) : (
                <select value={addForm.link_asset_id}
                  onChange={e => setAddForm({ ...addForm, link_asset_id: e.target.value })} className={inputCls}>
                  <option value="">Don't link</option>
                  {linkableAssets.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.name} · value {fmt(Number(a.currentValue) || 0)}
                    </option>
                  ))}
                </select>
              )}
              <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
                Links the loan to a physical asset so you can see (value − amount owed) at a glance.
              </div>
            </div>
          )}
          <p className={`text-xs ${theme.textSubtle}`}>
            Manual accounts won't auto-sync. Update the balance and add transactions yourself.
          </p>
          <div className="flex gap-2 pt-2">
            <button type="button" onClick={() => setShowAdd(false)}
              className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>
              Cancel
            </button>
            <motion.button whileTap={{ scale: 0.97 }} type="submit" disabled={adding}
              className="flex-1 bg-violet-500 hover:bg-violet-600 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60">
              {adding ? "Adding…" : "Add account"}
            </motion.button>
          </div>
        </form>
      </Sheet>

      <ReconcileSheet open={!!reconAccount} onClose={() => setReconAccount(null)}
        account={reconAccount} theme={theme} darkMode={darkMode} toast={toast}
        onFinalize={refreshAll} />
      <EditAccountSheet open={!!editingAccount} account={editingAccount}
        theme={theme} darkMode={darkMode} toast={toast}
        onClose={() => setEditingAccount(null)}
        // Narrow refresh — edit only changes name/balance/subtype on
        // one account row. No cascading effects on transactions or
        // aggregates (transaction rows don't denormalize the account
        // name; they join at render time via `accounts`).
        onSaved={() => { setEditingAccount(null); refreshAccounts(); refreshSummary(); }} />
    </div>
  );
}

// ─── Edit Account Sheet ──────────────────────────────────────────────────────
// Manual-account fields the user might realistically want to change after
// creation. Plaid-linked accounts are excluded from the edit surface
// (their balance is authoritative from the bank; renaming Plaid rows is
// a separate concern we don't expose here).
function EditAccountSheet({ open, onClose, account, theme, darkMode, toast, onSaved }) {
  const [form, setForm] = useState({ name: "", balance: "", subtype: "", is_business: false });
  const [saving, setSaving] = useState(false);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  useEffect(() => {
    if (!open || !account) return;
    setForm({
      name: account.name || "",
      // Loans store balance as a negative — surface the absolute value
      // in the input so the user edits "amount owed" as a positive.
      // On save the backend puts the sign back on.
      balance: String(account.type === "loan"
        ? Math.abs(Number(account.balance) || 0)
        : (account.balance ?? "")),
      subtype: account.subtype || "",
      is_business: !!account.isBusiness,
    });
  }, [open, account]);
  if (!open || !account) return null;
  const isLoan = account.type === "loan";
  const save = async () => {
    if (!form.name.trim()) { toast?.("Name required", "error"); return; }
    setSaving(true);
    try {
      await api.updateAccount(account.id, {
        name: form.name.trim(),
        balance: form.balance === "" ? undefined : Number(form.balance),
        subtype: form.subtype === "" ? null : form.subtype,
        is_business: form.is_business,
      });
      toast?.("Account updated", "success");
      onSaved?.();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title={`Edit · ${account.name}`} theme={theme}>
      <div className="space-y-3">
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Name</label>
          <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={inputCls} />
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>
            {isLoan ? "Amount owed" : "Balance"}
          </label>
          <input type="number" step="0.01" min={isLoan ? "0" : undefined} value={form.balance}
            onChange={e => setForm({ ...form, balance: e.target.value })} className={inputCls} />
          <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
            {isLoan
              ? "Type what you owe as a positive number. Coinvane flips the sign to negative behind the scenes so it correctly reduces your net worth."
              : "Editing the balance directly is one-shot — it does NOT post a corresponding transaction. Use the transaction list for anything that should show up in history."}
          </div>
        </div>
        {/* Subtype dropdown — same contextual set as the create form. */}
        {(account.type === "investment" || account.type === "credit" || account.type === "cash") && (
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Subtype</label>
            <select value={form.subtype}
              onChange={e => setForm({ ...form, subtype: e.target.value })} className={inputCls}>
              <option value="">— none —</option>
              {account.type === "investment" && (<>
                <option value="retirement">Retirement (401k / IRA / Roth / SEP / 403b)</option>
                <option value="hsa">HSA — health savings</option>
                <option value="529">529 — education savings</option>
                <option value="property">Real estate / property</option>
              </>)}
              {account.type === "credit" && <option value="heloc">HELOC — home equity line of credit</option>}
              {account.type === "cash" && <option value="property">Real estate / property</option>}
            </select>
          </div>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!!form.is_business}
            onChange={e => setForm({ ...form, is_business: e.target.checked })}
            className="w-4 h-4 accent-violet-500" />
          <span>Business account (Schedule C activity)</span>
        </label>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>Cancel</button>
          <button type="button" onClick={save} disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

export { AccountsTab };
