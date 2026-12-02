// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { createContext, useContext, useState, useCallback, useEffect } from "react";
import { api } from "../api/client.js";

const DataContext = createContext(null);

export function DataProvider({ children, enabled }) {
  const [accounts, setAccounts] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [budgets, setBudgets] = useState([]);
  const [goals, setGoals] = useState([]);
  const [notes, setNotes] = useState([]);
  const [categories, setCategories] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [holdings, setHoldings] = useState([]);
  const [assets, setAssets] = useState([]);
  const [summary, setSummary] = useState(null);
  const [investSummary, setInvestSummary] = useState(null);
  const [cashflow, setCashflow] = useState([]);
  const [byCategory, setByCategory] = useState([]);
  const [trackers, setTrackers] = useState({ income: null, credit: null, zeroBudget: null });
  const [budgetSuggestions, setBudgetSuggestions] = useState([]);
  const [loading, setLoading] = useState(false);

  // ──────────────────────────────────────────────────────────────────
  // refreshAll — the original one-shot that fetches every surface in
  // parallel. Still the right choice for cold-start, sync-on-open,
  // Plaid sync result, .cvn import, and any mutation whose blast
  // radius is hard to bound (e.g. "Clear all data"). Every existing
  // call site keeps using this — the narrower refreshers below are
  // additive only. Loading flag flips here so the header refresh-icon
  // spinner is tied to the full-refresh path only.
  // ──────────────────────────────────────────────────────────────────
  const refreshAll = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const [acc, txn, bud, gol, not, cat, ntf, hld, sum, isum, cf, bc, trk, sug, ast] = await Promise.all([
        api.getAccounts(), api.getTransactions({ limit: 200 }), api.getBudgets(),
        api.getGoals(), api.getNotes(), api.getCategories(), api.getNotifications(),
        api.getHoldings(), api.getAccountSummary(), api.getInvestmentSummary(),
        api.getCashflow(), api.getByCategory(),
        api.getBudgetTrackers().catch(() => ({ income: null, credit: null, zeroBudget: { income: 0, expected: 0, basis: 0, allocated: 0, spent: 0, remaining: 0 } })),
        api.getBudgetSuggestions().catch(() => []),
        api.listAssets().catch(() => []),
      ]);
      setAccounts(acc); setTransactions(txn); setBudgets(bud); setGoals(gol);
      setNotes(not); setCategories(cat); setNotifications(ntf); setHoldings(hld);
      setSummary(sum); setInvestSummary(isum); setCashflow(cf); setByCategory(bc);
      setTrackers(trk); setBudgetSuggestions(sug); setAssets(ast);
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => { if (enabled) refreshAll(); }, [enabled, refreshAll]);

  // ──────────────────────────────────────────────────────────────────
  // Narrow refreshers — ADDITIVE as of the refreshAll-split cleanup.
  //
  // Each one touches ONLY the endpoints for its named domain. No
  // cross-cutting fetches (no implicit summary, no cascading
  // invalidation). If a mutation changes multiple domains, the call
  // site should either chain explicit refreshers OR fall back to
  // refreshAll().
  //
  // None of the narrow refreshers flip `loading` — they're silent
  // background updates. The header spinner stays tied to refreshAll
  // only.
  //
  // All swallow errors silently (match refreshAll's optional-catch
  // behavior on the three endpoints that already had `.catch(...)`).
  // A failed narrow refresh leaves the previous state in place rather
  // than blanking the UI.
  //
  // To migrate a refreshAll() call site to a narrow refresher:
  //   1. Identify every data surface the mutation can affect (not
  //      just the obvious one — e.g. a transaction edit also touches
  //      accounts.balance, cashflow, byCategory, budgets, trackers).
  //   2. Either call the single matching refresher below, OR chain
  //      several. Only migrate when you can prove the narrower set
  //      is sufficient.
  //   3. If uncertain, leave refreshAll() in place — it's always
  //      safe, just more expensive.
  // ──────────────────────────────────────────────────────────────────

  const refreshAccounts = useCallback(async () => {
    if (!enabled) return;
    try {
      const acc = await api.getAccounts();
      setAccounts(acc);
    } catch { /* silent — keep previous state */ }
  }, [enabled]);

  const refreshTransactions = useCallback(async () => {
    if (!enabled) return;
    try {
      const txn = await api.getTransactions({ limit: 200 });
      setTransactions(txn);
    } catch { /* silent */ }
  }, [enabled]);

  const refreshBudgets = useCallback(async () => {
    if (!enabled) return;
    try {
      const [bud, trk, sug] = await Promise.all([
        api.getBudgets(),
        api.getBudgetTrackers().catch(() => ({ income: null, credit: null, zeroBudget: { income: 0, expected: 0, basis: 0, allocated: 0, spent: 0, remaining: 0 } })),
        api.getBudgetSuggestions().catch(() => []),
      ]);
      setBudgets(bud); setTrackers(trk); setBudgetSuggestions(sug);
    } catch { /* silent */ }
  }, [enabled]);

  const refreshGoals = useCallback(async () => {
    if (!enabled) return;
    try {
      const gol = await api.getGoals();
      setGoals(gol);
    } catch { /* silent */ }
  }, [enabled]);

  const refreshNotes = useCallback(async () => {
    if (!enabled) return;
    try {
      const not = await api.getNotes();
      setNotes(not);
    } catch { /* silent */ }
  }, [enabled]);

  const refreshCategories = useCallback(async () => {
    if (!enabled) return;
    try {
      const cat = await api.getCategories();
      setCategories(cat);
    } catch { /* silent */ }
  }, [enabled]);

  const refreshNotifications = useCallback(async () => {
    if (!enabled) return;
    try {
      const ntf = await api.getNotifications();
      setNotifications(ntf);
    } catch { /* silent */ }
  }, [enabled]);

  const refreshInvestments = useCallback(async () => {
    if (!enabled) return;
    try {
      const [hld, isum] = await Promise.all([
        api.getHoldings(),
        api.getInvestmentSummary(),
      ]);
      setHoldings(hld); setInvestSummary(isum);
    } catch { /* silent */ }
  }, [enabled]);

  const refreshAssets = useCallback(async () => {
    if (!enabled) return;
    try {
      const ast = await api.listAssets();
      setAssets(ast);
    } catch { /* silent */ }
  }, [enabled]);

  // Net-worth KPI + the account-summary row totals. Refresh this
  // after any mutation that changes account balances (manual txn,
  // account add/edit/delete, Plaid sync, etc.) if you're not already
  // using refreshAll.
  const refreshSummary = useCallback(async () => {
    if (!enabled) return;
    try {
      const sum = await api.getAccountSummary();
      setSummary(sum);
    } catch { /* silent */ }
  }, [enabled]);

  // Cashflow line + by-category pie — both derived from
  // transactions. Refresh when a transaction mutation changes aggregates.
  const refreshAggregates = useCallback(async () => {
    if (!enabled) return;
    try {
      const [cf, bc] = await Promise.all([
        api.getCashflow(),
        api.getByCategory(),
      ]);
      setCashflow(cf); setByCategory(bc);
    } catch { /* silent */ }
  }, [enabled]);

  const value = {
    accounts, transactions, budgets, goals, notes, categories, notifications,
    holdings, assets, summary, investSummary, cashflow, byCategory,
    trackers, budgetSuggestions,
    loading,
    // Original full-refresh — every existing call site still uses this.
    refreshAll,
    // Additive narrow refreshers (see comment block above). Available
    // for new code / gradual migration; no existing call site uses
    // them yet.
    refreshAccounts, refreshTransactions, refreshBudgets,
    refreshGoals, refreshNotes, refreshCategories,
    refreshNotifications, refreshInvestments, refreshAssets,
    refreshSummary, refreshAggregates,
    // Direct setters — preserved for callers that already optimistic-
    // update their slice of the context (e.g. patching detail state in
    // place without a round-trip to the server).
    setAccounts, setTransactions, setBudgets, setGoals, setNotes,
    setCategories, setNotifications, setHoldings, setAssets,
  };

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export function useData() {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error("useData must be used within DataProvider");
  return ctx;
}
