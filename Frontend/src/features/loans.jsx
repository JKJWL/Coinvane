// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Loans feature - LoansSection is rendered inside the Goals tab.
// Pure helpers (simulateDebts, projectPayoff) are client-side math
// used by LoanCard and DebtSimulator.
//
// In source order:
//   LOAN_TYPES         loan type dropdown options
//   simulateDebts      multi-loan payoff simulation (avalanche /
//                      snowball strategies, optional extra payment)
//   projectPayoff      single-loan payoff math; capped at 720 months
//                      so bad inputs don't runaway
//   LoansSection       the section (rendered inside GoalsTab).
//                      Hosts DebtSimulator (when >=2 loans) + list of
//                      LoanCards + LoanFormSheet + LoanPaymentSheet.
//   LoanPaymentSheet   record a payment on a loan; mirrors onto the
//                      linked bank account as an outflow txn.
//   DebtSimulator      strategy toggle + extra-payment slider +
//                      savings-vs-baseline comparison.
//   LoanCard           one loan row with balance, APR, monthly
//                      payment, inline amortization projection.
//   LoanFormSheet      create / edit a loan.
//   defaultLoanForm    seed values for a new loan.
//
// Public export: LoansSection (consumer: features/goals.jsx).

import React, { useState, useEffect, useMemo, useCallback } from "react";
import { Target, FileText, X, Car, Check, Trash2, Plus, Pencil, TrendingDown } from "lucide-react";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import { useToast, ConfirmDialog } from "../components/overlays.jsx";
import { fmt } from "../utils/format.js";
import { Sheet } from "../components/Sheet.jsx";
import { ProgressBar } from "../components/primitives.jsx";

// ─── Loans Section (under GoalsTab) ──────────────────────────────────────────
// Sits below the Goals list. Each loan card shows balance, APR, monthly
// payment, and lets the user run an amortization projection with an
// optional extra-payment slider. Amortization math runs client-side.
const LOAN_TYPES = [
  { id: "mortgage",    label: "Mortgage" },
  { id: "auto",        label: "Auto loan" },
  { id: "student",     label: "Student loan" },
  { id: "personal",    label: "Personal" },
  { id: "credit_card", label: "Credit card" },
  { id: "other",       label: "Other" },
];

// Simulate paying off a portfolio of debts under a chosen strategy with
// an optional monthly extra applied to whichever debt is "next" per
// strategy. Snowball rolls each cleared debt's minimum into the next
// target so the pool of "extra" grows over time — that's what makes the
// method work. Cap at 720 months to guard against bad inputs.
//   strategy = "avalanche"  → target = highest APR
//   strategy = "snowball"   → target = smallest balance
// Returns { months, totalInterest, feasible }. feasible=false means at
// least one debt's minimum doesn't cover its interest.
function simulateDebts(loans, strategy, monthlyExtra) {
  const debts = loans
    .map(l => ({
      id: l.id, name: l.name,
      balance: Number(l.current_balance),
      apr: Number(l.apr),
      min: Number(l.monthly_payment),
    }))
    .filter(d => d.balance > 0.005 && d.min > 0);
  if (debts.length === 0) {
    return { months: 0, totalInterest: 0, feasible: true };
  }
  let months = 0;
  let totalInterest = 0;
  const pickTarget = (active) => {
    if (strategy === "avalanche") {
      return active.reduce((a, b) => a.apr >= b.apr ? a : b);
    }
    return active.reduce((a, b) => a.balance <= b.balance ? a : b);
  };
  while (debts.some(d => d.balance > 0.005) && months < 720) {
    // Rolled-in snowball extra = minimums of already-cleared debts.
    const cleared = debts.filter(d => d.balance <= 0.005);
    const active  = debts.filter(d => d.balance > 0.005);
    let extra = Number(monthlyExtra) + cleared.reduce((s, d) => s + d.min, 0);
    const target = pickTarget(active);
    let anyProgress = false;
    for (const d of active) {
      const rate = d.apr / 12 / 100;
      const interest = d.balance * rate;
      totalInterest += interest;
      let pay = d.min;
      if (d === target) pay += extra;
      if (pay < interest + 0.005) {
        // Min doesn't cover interest — bail out as infeasible.
        return { months: Infinity, totalInterest: Infinity, feasible: false };
      }
      const newBal = d.balance + interest - pay;
      if (newBal <= 0.005) {
        extra = Math.max(0, -newBal);
        d.balance = 0;
      } else {
        d.balance = newBal;
      }
      anyProgress = true;
    }
    if (!anyProgress) break;
    months++;
  }
  if (months >= 720 && debts.some(d => d.balance > 0.005)) {
    return { months: Infinity, totalInterest: Infinity, feasible: false };
  }
  return { months, totalInterest, feasible: true };
}

// Given balance, APR, and monthly payment, iterate month-by-month until
// paid off. Returns { months, totalInterest, months_over_term }.
// Caps at 720 (60 years) so a bad payment number can't infinite-loop.
function projectPayoff(balance, apr, monthlyPayment, extra = 0) {
  const r = Number(apr) / 12 / 100;
  const pay = Number(monthlyPayment) + Number(extra);
  if (pay <= 0) return { months: Infinity, totalInterest: Infinity, principalPaid: 0 };
  let bal = Number(balance);
  let months = 0;
  let totalInterest = 0;
  const startBal = bal;
  while (bal > 0 && months < 720) {
    const interest = bal * r;
    // If the payment doesn't even cover the interest, we'll never pay off.
    if (pay <= interest + 0.01) return { months: Infinity, totalInterest: Infinity, principalPaid: 0 };
    totalInterest += interest;
    bal = bal + interest - pay;
    months++;
    if (bal < 0.01) bal = 0;
  }
  return { months, totalInterest, principalPaid: startBal };
}

function LoansSection({ theme, darkMode, toast }) {
  const { accounts, refreshAll } = useData();
  const [loans, setLoans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [strategy, setStrategy] = useState("avalanche"); // "avalanche" | "snowball"

  const load = useCallback(async () => {
    try { setLoans(await api.listLoans()); }
    catch { toast?.("Failed to load loans", "error"); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const activeLoans = loans;
  const totalBalance = activeLoans.reduce((s, l) => s + Number(l.current_balance), 0);
  const totalMonthly = activeLoans.reduce((s, l) => s + Number(l.monthly_payment), 0);

  // Snowball = smallest balance first. Avalanche = highest APR first.
  const orderedLoans = useMemo(() => {
    const sorted = [...activeLoans];
    if (strategy === "avalanche") sorted.sort((a, b) => Number(b.apr) - Number(a.apr));
    else sorted.sort((a, b) => Number(a.current_balance) - Number(b.current_balance));
    return sorted;
  }, [activeLoans, strategy]);

  const removeLoan = async (loan) => {
    if (!window.confirm(`Archive loan "${loan.name}"? Its record will be kept.`)) return;
    try {
      await api.deleteLoan(loan.id);
      toast?.("Loan archived", "success");
      load();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const [payingLoan, setPayingLoan] = useState(null);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-semibold">Debts &amp; loans</h3>
          <p className={`text-xs ${theme.textSubtle}`}>
            Track balance, APR, and payoff projections.
          </p>
        </div>
        <button type="button" onClick={() => { setEditing(null); setShowForm(true); }}
          className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-violet-500 text-white hover:bg-violet-600 flex items-center gap-1">
          <Plus className="w-3.5 h-3.5" /> Add loan
        </button>
      </div>

      {loading ? (
        <div className={`text-sm ${theme.textSubtle}`}>Loading…</div>
      ) : activeLoans.length === 0 ? (
        <div className={`${theme.surface} rounded-2xl border ${theme.border} p-6 text-center`}>
          <TrendingDown className={`w-6 h-6 mx-auto ${theme.textSubtle} mb-1`} />
          <p className={`text-xs ${theme.textSubtle}`}>
            No loans tracked yet.
          </p>
        </div>
      ) : (
        <>
          {activeLoans.length >= 2 && (
            <DebtSimulator loans={activeLoans} strategy={strategy} setStrategy={setStrategy}
              totalBalance={totalBalance} totalMonthly={totalMonthly}
              theme={theme} darkMode={darkMode} />
          )}
          <div className="space-y-2">
            {orderedLoans.map(loan => (
              <LoanCard key={loan.id} loan={loan} theme={theme} darkMode={darkMode}
                onEdit={() => { setEditing(loan); setShowForm(true); }}
                onPayment={() => setPayingLoan(loan)}
                onRemove={() => removeLoan(loan)} />
            ))}
          </div>
        </>
      )}

      <LoanFormSheet
        open={showForm}
        onClose={() => { setShowForm(false); setEditing(null); }}
        editing={editing}
        accounts={accounts}
        theme={theme}
        darkMode={darkMode}
        toast={toast}
        onSaved={() => { setShowForm(false); setEditing(null); load(); }}
      />
      <LoanPaymentSheet open={!!payingLoan} loan={payingLoan}
        accounts={accounts} theme={theme} darkMode={darkMode} toast={toast}
        onClose={() => setPayingLoan(null)}
        onSaved={(resp) => {
          // Optimistically patch the current_balance in local state so
          // the card updates instantly. The follow-up load() will
          // reconcile against whatever else changed.
          if (payingLoan && resp && Number.isFinite(Number(resp.current_balance))) {
            const newBal = Number(resp.current_balance);
            setLoans(prev => prev.map(l =>
              l.id === payingLoan.id ? { ...l, current_balance: newBal } : l
            ));
          }
          setPayingLoan(null);
          load();
          refreshAll?.();
        }} />
    </div>
  );
}

// ─── Loan payment sheet ───────────────────────────────────────────────────────
// Records a payment against a loan record AND, when a source account is
// picked, posts a matching outflow transaction on that account. The
// backend keeps loans + accounts in the two decoupled tables it's had
// since Stage 2; this sheet just gives the user one action to hit both.
function LoanPaymentSheet({ open, onClose, loan, accounts, theme, darkMode, toast, onSaved }) {
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState("");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  useEffect(() => {
    if (!open || !loan) return;
    setAmount(String(loan.monthly_payment || ""));
    setAccountId("");
    setDate(new Date().toISOString().slice(0, 10));
  }, [open, loan]);
  if (!open || !loan) return null;
  // Payment sources: cash / checking style accounts. Credit cards + loans
  // themselves are hidden — you don't pay a loan from another loan.
  const paymentSources = accounts.filter(a => a.type === "cash" || a.type === "credit");
  const save = async () => {
    const n = Number(amount);
    if (!(n > 0)) { toast?.("Enter a positive amount", "error"); return; }
    setSaving(true);
    try {
      const resp = await api.recordLoanPayment(loan.id, n, {
        accountId: accountId ? Number(accountId) : undefined,
        date,
      });
      // The backend returns the new current_balance so the caller can
      // reconcile local state without waiting for the follow-up list
      // refetch. Toast reads the returned number so the user sees the
      // outcome even if the sidebar hasn't caught up yet.
      const newBalance = Number(resp?.current_balance);
      const before = Number(loan.current_balance || 0);
      const reduction = Number.isFinite(newBalance) ? (before - newBalance) : n;
      toast?.(
        Number.isFinite(newBalance)
          ? `Payment of ${fmt(reduction)} recorded — balance now ${fmt(newBalance)}`
          : `Payment of ${fmt(n)} recorded`,
        "success"
      );
      onSaved?.(resp);
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title={`Payment · ${loan.name}`} theme={theme}>
      <div className="space-y-3">
        <div className={`text-xs ${theme.textSubtle}`}>
          Current balance {fmt(Number(loan.current_balance) || 0)} · monthly {fmt(Number(loan.monthly_payment) || 0)}
        </div>
        {!loan.linked_account_id && accounts.some(a => a.type === "loan") && (
          <div className={`text-[11px] rounded-xl p-2 ${darkMode ? "bg-amber-500/10 text-amber-300 border border-amber-500/30" : "bg-amber-50 text-amber-700 border border-amber-200"}`}>
            This loan isn't linked to a loan-type account, so recording a payment won't reduce anything in the Accounts tab. Edit the loan to point it at the matching loan account and future payments will mirror across automatically.
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Amount</label>
            <input type="number" step="0.01" min="0" value={amount}
              onChange={e => setAmount(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Date</label>
            <input type="date" value={date} onChange={e => setDate(e.target.value)} className={inputCls} />
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Paid from (optional)</label>
          <select value={accountId} onChange={e => setAccountId(e.target.value)} className={inputCls}>
            <option value="">— none — just decrement the loan balance</option>
            {paymentSources.map(a => (
              <option key={a.id} value={a.id}>{a.name}{a.institution ? ` · ${a.institution}` : ""}</option>
            ))}
          </select>
          <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
            Picking an account also posts an outflow transaction there so the payment shows on cashflow + budgets.
          </div>
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>Cancel</button>
          <button type="button" onClick={save} disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {saving ? "Recording…" : "Record payment"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

// ─── DebtSimulator (unified payoff planner across all loans) ─────────────
// Shown at the top of LoansSection when the user has 2+ debts. Combines
// every loan into one "throw $X/mo extra at the pile" model. Cascades
// each cleared debt's minimum onto the current target debt (that's the
// snowball/avalanche effect). Renders headline "months saved / interest
// saved" vs. baseline (extra = 0).
function DebtSimulator({ loans, strategy, setStrategy, totalBalance, totalMonthly, theme, darkMode }) {
  const [extra, setExtra] = useState(0);
  const baseline = useMemo(() => simulateDebts(loans, strategy, 0), [loans, strategy]);
  const withExtra = useMemo(() => simulateDebts(loans, strategy, extra), [loans, strategy, extra]);
  const target = useMemo(() => {
    if (loans.length === 0) return null;
    if (strategy === "avalanche") {
      return loans.reduce((a, b) => Number(a.apr) >= Number(b.apr) ? a : b);
    }
    return loans.reduce((a, b) => Number(a.current_balance) <= Number(b.current_balance) ? a : b);
  }, [loans, strategy]);
  const fmtMonths = (m) => {
    if (!Number.isFinite(m)) return "never";
    const y = Math.floor(m / 12); const r = m % 12;
    if (y === 0) return `${r} mo`;
    if (r === 0) return `${y} yr`;
    return `${y} yr ${r} mo`;
  };
  const interestSaved = Number.isFinite(baseline.totalInterest) && Number.isFinite(withExtra.totalInterest)
    ? Math.max(0, baseline.totalInterest - withExtra.totalInterest) : 0;
  const monthsSaved = Number.isFinite(baseline.months) && Number.isFinite(withExtra.months)
    ? Math.max(0, baseline.months - withExtra.months) : 0;
  const maxExtra = Math.max(500, Math.round(totalMonthly * 2));

  return (
    <div className={`${theme.surface} rounded-2xl border ${theme.border} p-4 space-y-3`}>
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <div className="text-sm font-semibold">Debt payoff simulator</div>
          <div className={`text-xs ${theme.textSubtle}`}>
            Balance: <span className="private-amount" tabIndex={0}>{fmt(totalBalance)}</span> ·
            Minimums: <span className="private-amount" tabIndex={0}>{fmt(totalMonthly)}</span>/mo
          </div>
        </div>
        <div className={`flex items-center gap-1 p-0.5 rounded-full ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
          <button onClick={() => setStrategy("avalanche")}
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${strategy === "avalanche" ? "bg-violet-500 text-white" : theme.textMuted}`}>
            Avalanche
          </button>
          <button onClick={() => setStrategy("snowball")}
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${strategy === "snowball" ? "bg-violet-500 text-white" : theme.textMuted}`}>
            Snowball
          </button>
        </div>
      </div>

      <div className={`rounded-xl border ${theme.border} p-3`}>
        <div className="flex items-center justify-between text-xs mb-1.5">
          <span className={theme.textSubtle}>Extra $ / month across all debts</span>
          <span className="private-amount font-semibold" tabIndex={0}>+{fmt(extra)}</span>
        </div>
        <input type="range" min="0" max={maxExtra} step="10"
          value={extra} onChange={e => setExtra(Number(e.target.value))}
          className="w-full accent-violet-500" />
        <div className={`text-[11px] ${theme.textSubtle} mt-1`}>
          {strategy === "avalanche"
            ? "Throw the extra at the highest-APR debt. As each debt clears, its minimum rolls into the next target."
            : "Throw the extra at the smallest-balance debt. As each debt clears, its minimum rolls into the next target."}
          {target && (
            <> Target: <span className="font-semibold text-violet-500">{target.name}</span>.</>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs">
        <div className={`rounded-xl border ${theme.border} p-3`}>
          <div className={theme.textSubtle}>Baseline (min only)</div>
          <div className="font-semibold text-sm">{fmtMonths(baseline.months)}</div>
          <div className={theme.textSubtle}>
            Interest: <span className="private-amount" tabIndex={0}>
              {Number.isFinite(baseline.totalInterest) ? fmt(baseline.totalInterest) : "—"}
            </span>
          </div>
        </div>
        <div className={`rounded-xl border ${theme.border} p-3`}>
          <div className={theme.textSubtle}>With extra + rollover</div>
          <div className={`font-semibold text-sm ${extra > 0 && withExtra.feasible ? "text-emerald-500" : ""}`}>
            {fmtMonths(withExtra.months)}
          </div>
          <div className={theme.textSubtle}>
            Interest: <span className="private-amount" tabIndex={0}>
              {Number.isFinite(withExtra.totalInterest) ? fmt(withExtra.totalInterest) : "—"}
            </span>
          </div>
        </div>
      </div>

      {extra > 0 && withExtra.feasible && (interestSaved > 0 || monthsSaved > 0) && (
        <div className={`text-xs ${theme.textSubtle} pt-1 border-t ${theme.border}`}>
          Saves <span className="private-amount font-semibold text-emerald-500" tabIndex={0}>
            {fmt(interestSaved)}
          </span> in interest and{" "}
          <span className="font-semibold text-emerald-500">
            {monthsSaved} month{monthsSaved === 1 ? "" : "s"}
          </span> off total payoff.
        </div>
      )}
      {(!baseline.feasible || !withExtra.feasible) && (
        <div className="text-xs text-rose-500">
          At least one debt's minimum doesn't cover its monthly interest — payoff isn't reachable at the current inputs.
        </div>
      )}
    </div>
  );
}

function LoanCard({ loan, theme, darkMode, onEdit, onPayment, onRemove }) {
  const [extra, setExtra] = useState(0);
  const base = projectPayoff(loan.current_balance, loan.apr, loan.monthly_payment, 0);
  const withExtra = projectPayoff(loan.current_balance, loan.apr, loan.monthly_payment, extra);
  const paidOffPct = Number(loan.principal) > 0
    ? Math.round(((Number(loan.principal) - Number(loan.current_balance)) / Number(loan.principal)) * 100)
    : 0;
  // PITI = P&I + tax + insurance + PMI + other. Zero when nothing set.
  const eTax   = Number(loan.escrow_tax || 0);
  const eIns   = Number(loan.escrow_insurance || 0);
  const ePmi   = Number(loan.escrow_pmi || 0);
  const eOther = Number(loan.escrow_other || 0);
  const escrowTotal = eTax + eIns + ePmi + eOther;
  const piti = Number(loan.monthly_payment) + escrowTotal;
  const hasEscrow = escrowTotal > 0;
  const fmtMonths = (m) => {
    if (!Number.isFinite(m)) return "never (payment too low)";
    const y = Math.floor(m / 12); const r = m % 12;
    if (y === 0) return `${r} mo`;
    if (r === 0) return `${y} yr`;
    return `${y} yr ${r} mo`;
  };
  return (
    <div className={`${theme.surface} rounded-2xl border ${theme.border} p-4`}>
      <div className="flex items-start justify-between gap-3 mb-2">
        <div className="flex-1 min-w-0">
          <div className="font-semibold text-sm">{loan.name}</div>
          <div className={`text-xs ${theme.textSubtle} mt-0.5`}>
            {(LOAN_TYPES.find(t => t.id === loan.loan_type) || {}).label || "Other"} ·
            {" "}{Number(loan.apr).toFixed(2)}% APR ·
            {" "}<span className="private-amount" tabIndex={0}>{fmt(Number(loan.monthly_payment))}</span>/mo
          </div>
        </div>
        <div className="text-right flex-shrink-0">
          <div className="text-sm font-bold private-amount" tabIndex={0}>{fmt(Number(loan.current_balance))}</div>
          <div className={`text-[10px] ${theme.textSubtle}`}>
            of <span className="private-amount" tabIndex={0}>{fmt(Number(loan.principal))}</span>
          </div>
        </div>
      </div>
      <ProgressBar value={paidOffPct} color="bg-emerald-500" darkMode={darkMode} />
      <div className={`text-[11px] ${theme.textSubtle} mt-1 mb-3`}>{paidOffPct}% paid off</div>

      {/* PITI breakdown — only rendered when the user has entered any
          escrow amounts. Segments render in proportion to $ amount so the
          visual maps 1:1 to the label totals. */}
      {hasEscrow && (
        <div className={`rounded-xl border ${theme.border} p-3 mb-3`}>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className={theme.textSubtle}>Full monthly (PITI)</span>
            <span className="font-semibold private-amount" tabIndex={0}>{fmt(piti)}/mo</span>
          </div>
          <div className={`h-2 rounded-full overflow-hidden flex ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
            {[
              { v: Number(loan.monthly_payment), c: "#8b5cf6", label: "P&I" },
              { v: eTax,   c: "#f59e0b", label: "Tax" },
              { v: eIns,   c: "#0ea5e9", label: "Insurance" },
              { v: ePmi,   c: "#f43f5e", label: "PMI" },
              { v: eOther, c: "#64748b", label: "Other" },
            ].filter(s => s.v > 0).map((s, i) => (
              <div key={i} title={`${s.label}: ${fmt(s.v)}/mo`}
                style={{ width: `${(s.v / piti) * 100}%`, background: s.c }} />
            ))}
          </div>
          <div className={`mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10px] ${theme.textSubtle}`}>
            <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-violet-500" /> P&amp;I <span className="private-amount ml-auto" tabIndex={0}>{fmt(Number(loan.monthly_payment))}</span></div>
            {eTax > 0   && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-500" /> Tax <span className="private-amount ml-auto" tabIndex={0}>{fmt(eTax)}</span></div>}
            {eIns > 0   && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-sky-500" /> Ins <span className="private-amount ml-auto" tabIndex={0}>{fmt(eIns)}</span></div>}
            {ePmi > 0   && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-rose-500" /> PMI <span className="private-amount ml-auto" tabIndex={0}>{fmt(ePmi)}</span></div>}
            {eOther > 0 && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-slate-500" /> Other <span className="private-amount ml-auto" tabIndex={0}>{fmt(eOther)}</span></div>}
          </div>
        </div>
      )}

      <div className={`rounded-xl border ${theme.border} p-3 space-y-2`}>
        <div className="flex items-center justify-between text-xs">
          <div className={theme.textSubtle}>Extra payment</div>
          <div className="private-amount font-semibold" tabIndex={0}>
            +{fmt(extra)}/mo
          </div>
        </div>
        <input type="range" min="0" max={Math.max(500, Math.round(Number(loan.monthly_payment) * 2))} step="10"
          value={extra} onChange={e => setExtra(Number(e.target.value))}
          className="w-full accent-violet-500" />
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <div className={theme.textSubtle}>Payoff (current)</div>
            <div className="font-semibold">{fmtMonths(base.months)}</div>
            <div className={theme.textSubtle}>
              Interest: <span className="private-amount" tabIndex={0}>
                {Number.isFinite(base.totalInterest) ? fmt(base.totalInterest) : "—"}
              </span>
            </div>
          </div>
          <div>
            <div className={theme.textSubtle}>With extra</div>
            <div className={`font-semibold ${extra > 0 ? "text-emerald-500" : ""}`}>
              {fmtMonths(withExtra.months)}
            </div>
            <div className={theme.textSubtle}>
              Interest: <span className="private-amount" tabIndex={0}>
                {Number.isFinite(withExtra.totalInterest) ? fmt(withExtra.totalInterest) : "—"}
              </span>
            </div>
          </div>
        </div>
        {Number.isFinite(base.totalInterest) && Number.isFinite(withExtra.totalInterest) && extra > 0 && (
          <div className={`text-[11px] ${theme.textSubtle} pt-1 border-t ${theme.border}`}>
            Saves <span className="private-amount font-semibold text-emerald-500" tabIndex={0}>
              {fmt(base.totalInterest - withExtra.totalInterest)}
            </span> in interest and{" "}
            <span className="font-semibold text-emerald-500">
              {base.months - withExtra.months} month{base.months - withExtra.months === 1 ? "" : "s"}
            </span> off the term.
          </div>
        )}
      </div>

      <div className="flex gap-1.5 mt-3 flex-wrap">
        <button type="button" onClick={onPayment}
          className="flex-1 min-w-[100px] py-1.5 rounded-lg text-xs font-semibold bg-violet-500 text-white hover:bg-violet-600 flex items-center justify-center gap-1">
          <Check className="w-3 h-3" /> Record payment
        </button>
        <button type="button" onClick={onEdit}
          className={`py-1.5 px-3 rounded-lg text-xs font-semibold border ${theme.border} ${theme.hover} flex items-center gap-1`}>
          <Pencil className="w-3 h-3" /> Edit
        </button>
        <button type="button" onClick={() => api.exportAmortizationPDF(loan.id)}
          className={`py-1.5 px-3 rounded-lg text-xs font-semibold border ${theme.border} ${theme.hover} flex items-center gap-1`}>
          <FileText className="w-3 h-3" /> Amort PDF
        </button>
        <button type="button" onClick={onRemove}
          className={`py-1.5 px-2 rounded-lg text-xs font-semibold border ${theme.border} text-rose-500 hover:bg-rose-500/10`}>
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
}

function LoanFormSheet({ open, onClose, editing, accounts, theme, darkMode, toast, onSaved }) {
  const [form, setForm] = useState(() => defaultLoanForm());
  const [saving, setSaving] = useState(false);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setForm({
        name: editing.name || "",
        loan_type: editing.loan_type || "other",
        principal: String(editing.principal ?? ""),
        current_balance: String(editing.current_balance ?? ""),
        apr: String(editing.apr ?? ""),
        term_months: String(editing.term_months ?? ""),
        monthly_payment: String(editing.monthly_payment ?? ""),
        start_date: editing.start_date?.slice(0, 10) || new Date().toISOString().slice(0, 10),
        linked_account_id: editing.linked_account_id || "",
        notes: editing.notes || "",
        escrow_tax: String(editing.escrow_tax ?? ""),
        escrow_insurance: String(editing.escrow_insurance ?? ""),
        escrow_pmi: String(editing.escrow_pmi ?? ""),
        escrow_other: String(editing.escrow_other ?? ""),
      });
    } else {
      setForm(defaultLoanForm());
    }
  }, [open, editing]);

  const save = async () => {
    if (!form.name.trim() || !form.principal || !form.current_balance) {
      toast?.("Name, principal, and current balance are required", "error");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        ...form,
        principal: Number(form.principal),
        current_balance: Number(form.current_balance),
        apr: Number(form.apr) || 0,
        term_months: Number(form.term_months) || 0,
        monthly_payment: Number(form.monthly_payment) || 0,
        linked_account_id: form.linked_account_id || null,
        escrow_tax:       Number(form.escrow_tax) || 0,
        escrow_insurance: Number(form.escrow_insurance) || 0,
        escrow_pmi:       Number(form.escrow_pmi) || 0,
        escrow_other:     Number(form.escrow_other) || 0,
      };
      if (editing) {
        await api.updateLoan(editing.id, payload);
        toast?.("Loan updated", "success");
      } else {
        await api.createLoan(payload);
        toast?.("Loan created", "success");
      }
      onSaved();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setSaving(false); }
  };

  return (
    <Sheet open={open} onClose={onClose} title={editing ? "Edit loan" : "Add loan"} theme={theme}>
      <div className="space-y-3">
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Name</label>
          <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })}
            placeholder="e.g. Mortgage, Car loan" className={inputCls} />
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Type</label>
          <select value={form.loan_type} onChange={e => setForm({ ...form, loan_type: e.target.value })} className={inputCls}>
            {LOAN_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Original principal</label>
            <input type="number" step="0.01" value={form.principal}
              onChange={e => setForm({ ...form, principal: e.target.value })}
              className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Current balance</label>
            <input type="number" step="0.01" value={form.current_balance}
              onChange={e => setForm({ ...form, current_balance: e.target.value })}
              className={inputCls} />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>APR %</label>
            <input type="number" step="0.01" value={form.apr}
              onChange={e => setForm({ ...form, apr: e.target.value })}
              className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Term (months)</label>
            <input type="number" value={form.term_months}
              onChange={e => setForm({ ...form, term_months: e.target.value })}
              className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Monthly pmt</label>
            <input type="number" step="0.01" value={form.monthly_payment}
              onChange={e => setForm({ ...form, monthly_payment: e.target.value })}
              className={inputCls} />
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Start date</label>
          <input type="date" value={form.start_date}
            onChange={e => setForm({ ...form, start_date: e.target.value })}
            className={inputCls} />
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>
            Linked loan account (optional)
          </label>
          <select value={form.linked_account_id} onChange={e => setForm({ ...form, linked_account_id: e.target.value })} className={inputCls}>
            <option value="">Not linked</option>
            {accounts.filter(a => a.type === "loan").map(a => (
              <option key={a.id} value={a.id}>{a.name}{a.institution ? ` · ${a.institution}` : ""}</option>
            ))}
          </select>
          <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
            Point this at the loan account in your Accounts tab that mirrors this debt. Recording a payment on this tracker will then also reduce that account's balance automatically.
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Notes</label>
          <textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}
            rows={2} className={inputCls} />
        </div>

        {/* Escrow breakdown — mortgage-specific but not gated so the user
            can still track PMI on non-conventional loans if they want to. */}
        <details className={`rounded-2xl border ${theme.border}`} open={form.loan_type === "mortgage"}>
          <summary className={`px-3 py-2 text-xs font-semibold ${theme.textSubtle} cursor-pointer select-none`}>
            Escrow breakdown (monthly, on top of P&amp;I)
          </summary>
          <div className="grid grid-cols-2 gap-3 p-3">
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Property tax</label>
              <input type="number" step="0.01" value={form.escrow_tax}
                onChange={e => setForm({ ...form, escrow_tax: e.target.value })}
                placeholder="0.00" className={inputCls} />
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Homeowners insurance</label>
              <input type="number" step="0.01" value={form.escrow_insurance}
                onChange={e => setForm({ ...form, escrow_insurance: e.target.value })}
                placeholder="0.00" className={inputCls} />
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>PMI</label>
              <input type="number" step="0.01" value={form.escrow_pmi}
                onChange={e => setForm({ ...form, escrow_pmi: e.target.value })}
                placeholder="0.00" className={inputCls} />
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Other (HOA, etc.)</label>
              <input type="number" step="0.01" value={form.escrow_other}
                onChange={e => setForm({ ...form, escrow_other: e.target.value })}
                placeholder="0.00" className={inputCls} />
            </div>
          </div>
        </details>

        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>
            Cancel
          </button>
          <button type="button" onClick={save} disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {saving ? "Saving…" : editing ? "Save changes" : "Create loan"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function defaultLoanForm() {
  return {
    name: "", loan_type: "other",
    principal: "", current_balance: "",
    apr: "", term_months: "", monthly_payment: "",
    start_date: new Date().toISOString().slice(0, 10),
    linked_account_id: "", notes: "",
    escrow_tax: "", escrow_insurance: "", escrow_pmi: "", escrow_other: "",
  };
}

export { LoansSection };
