// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Budgets feature — the Budgets tab, plus every subcomponent it uses.
// Extracted verbatim from App.jsx; zero behavior change; same prop
// signatures; same API calls.
//
// What lives here (in source order below):
//   IncomeTracker         — pinned income card at top of BudgetsTab.
//   CreditTracker         — credit-card usage card (only when a credit
//                           account exists).
//   ZeroBudgetSummary     — three-bar footer card (current income,
//                           expected income, usage).
//   SuggestionChips       — "Suggested" pill row for new category
//                           budgets.
//   BudgetHistoryDropdown — "Past period" picker beside "+ New Budget".
//   BudgetCard            — a single budget row; the Reorder.Group
//                           children. Includes the Feature 1
//                           expand-to-see-transactions panel.
//   BudgetsTab            — the tab itself; owns reorder state,
//                           history view, Reorder.Group lifecycle.
//
// Why they all live here together: BudgetsTab is the ONLY consumer
// of every subcomponent (confirmed by grep across App.jsx before the
// move). Nothing is re-exported for another file; only `BudgetsTab`
// is what App.jsx renders.
//
// Load-bearing patterns preserved per CLAUDE.md:
//   - Reorder.Group values={orderedIds}  (primitive numbers, stable
//     === across refetches — rebinding to fresh budget *objects* on
//     every refreshAll was the bug that froze motion.div's on OTHER
//     tabs at opacity:0 after a budget delete).
//   - hasMountedReorderRef latch — once mounted with items, stays
//     mounted for the rest of the session (even at ordered=[]),
//     because unmounting a populated Reorder.Group corrupts
//     framer-motion's global projection tracker.
//   - History view is a SEPARATE subtree, not a prop rebind of
//     Reorder.Group's values (that also corrupted projection state).
//   - Dropdown filters out empty past periods so navigating into one
//     can't trigger the empty-values corruption pattern.
//   - 400ms setTimeout before refreshAll on delete, cancelled on
//     unmount — otherwise the 14-setState cascade lands mid-mount-
//     animation on a destination tab and framer-motion 11.3 fails
//     to commit "hidden → visible" and leaves motion.div's at
//     opacity:0.
// None of these are moved here for stylistic reasons; every one has
// a reproducible freeze behind it. Do not "simplify" them.

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { motion, AnimatePresence, Reorder, LayoutGroup } from "framer-motion";
import {
  ArrowUpRight, DollarSign, CreditCard, Check, Sparkles, Briefcase,
  Calendar, ChevronDown, Pencil, Trash2, GripVertical, ChevronRight,
  Lock, Unlock, Plus, PieChart as PieChartIcon,
} from "lucide-react";
import { useAuth } from "../hooks/useAuth.js";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import {
  fmt, fmtShort, fmtPeriodLabel, fmtCadence, getBudgetPeriods,
} from "../utils/format.js";
import { CAT_ICONS, CAT_COLORS } from "../constants/categories.js";
import { AnimatedNumber, ProgressBar } from "../components/primitives.jsx";
import { PendingPill } from "../components/pills.jsx";
import { Sheet } from "../components/Sheet.jsx";
import { ConfirmDialog } from "../components/overlays.jsx";

// ── Income tracker — pinned at top of BudgetsTab ──────────────────────
// `readOnly` (true when the user is viewing a past period) disables the
// tap-to-configure action and hides the "tap to change" hint.
function IncomeTracker({ tracker, theme, darkMode, onConfigure, readOnly = false }) {
  const total = Number(tracker?.total || 0);
  const period = tracker?.period || "monthly";
  return (
    <motion.button
      whileTap={readOnly ? undefined : { scale: 0.99 }}
      onClick={readOnly ? undefined : onConfigure}
      disabled={readOnly}
      className={`w-full text-left relative rounded-2xl bg-gradient-to-br from-violet-500 to-violet-700 p-5 text-white shadow-sm shadow-violet-500/30 overflow-hidden ${readOnly ? "cursor-default" : ""}`}>
      <div className="flex items-start justify-between">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.14em] opacity-90 flex items-center gap-1.5">
            <ArrowUpRight className="w-3.5 h-3.5 rotate-180" /> Income
          </div>
          <div className="text-3xl font-bold mt-1 tracking-tight private-amount" tabIndex={0}>
            <AnimatedNumber value={total} format={fmt} duration={0.6} />
          </div>
          <div className="text-xs opacity-85 mt-1">
            {fmtPeriodLabel(period, tracker?.periodDays)}{!readOnly && " · tap to change"}
          </div>
        </div>
        <div className="w-10 h-10 rounded-full bg-white/20 flex items-center justify-center">
          <DollarSign className="w-5 h-5" />
        </div>
      </div>
    </motion.button>
  );
}

// ── Credit usage tracker (only when credit accounts exist) ─────────────────
// `readOnly` (true when the user is viewing a past period) disables the
// tap-to-configure action and hides the "tap to change" hint.
function CreditTracker({ tracker, theme, darkMode, onConfigure, readOnly = false }) {
  const total = Number(tracker?.total || 0);
  const period = tracker?.period || "monthly";
  return (
    <motion.button
      whileTap={readOnly ? undefined : { scale: 0.99 }}
      onClick={readOnly ? undefined : onConfigure}
      disabled={readOnly}
      className={`w-full text-left ${theme.surface} border ${theme.border} rounded-2xl p-5 ${readOnly ? "cursor-default" : ""}`}>
      <div className="flex items-start justify-between">
        <div className="min-w-0">
          <div className={`text-[11px] font-semibold uppercase tracking-[0.14em] ${theme.textSubtle} flex items-center gap-1.5`}>
            <CreditCard className="w-3.5 h-3.5" /> Credit Card Usage
          </div>
          <div className="text-2xl font-bold mt-1 tracking-tight text-rose-500 private-amount" tabIndex={0}>
            <AnimatedNumber value={total} format={fmt} duration={0.6} />
          </div>
          <div className={`text-xs ${theme.textSubtle} mt-1`}>
            {fmtPeriodLabel(period, tracker?.periodDays)}{!readOnly && " · tap to change"}
          </div>
          {tracker?.cards?.length > 1 && (
            <div className="flex flex-wrap gap-1.5 mt-3">
              {tracker.cards.map(c => (
                <div key={c.accountId}
                  className={`text-[10px] font-semibold px-2 py-1 rounded-full ${darkMode ? "bg-rose-500/10 text-rose-400" : "bg-rose-50 text-rose-600"}`}>
                  <span className="private-name" tabIndex={0}>{c.accountName}</span>: <span className="private-amount" tabIndex={0}>{fmtShort(c.used)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className={`w-10 h-10 rounded-full flex items-center justify-center ${darkMode ? "bg-rose-500/15 text-rose-400" : "bg-rose-50 text-rose-500"}`}>
          <CreditCard className="w-5 h-5" />
        </div>
      </div>
    </motion.button>
  );
}

// ── Zero-budget summary at bottom (Feature 6) ──────────────────────────────
// Three stacked bars:
//   1. Current income (green) — money that has actually landed this period
//   2. Expected income (violet) — sum of scheduled income marked
//      `budget_expected_income` (hidden if 0)
//   3. Usage — allocated ÷ basis, where basis = expected when > 0, else
//      current. Always visible.
// The "remaining to budget" pill and the zero-balanced indicator both key
// on `basis`, so the same fallback applies to the slider math.
function ZeroBudgetSummary({ zb, theme, darkMode }) {
  if (!zb) return null;
  const income = Number(zb.income || 0);
  const expected = Number(zb.expected || 0);
  const allocated = Number(zb.allocated || 0);
  // Actual dollars spent across all category budgets this period.
  // Distinct from `allocated` — allocated is the sum of budget CAPS,
  // spent is what's actually left the accounts. Drives the "Budget
  // usage" bar so 100% means "you've hit your income", not "you've
  // planned to hit it".
  const spent = Number(zb.spent || 0);
  // Basis: expected wins when the user has scheduled any income, else
  // current income takes over so the slider still means something on a
  // brand-new setup.
  const basis = expected > 0 ? expected : income;
  const remaining = basis - allocated;
  const balanced = Math.abs(remaining) < 1;
  const usagePct = basis > 0 ? Math.min(200, (spent / basis) * 100) : 0;
  const usageOver = usagePct > 100;

  return (
    <div className={`${theme.surface} border ${theme.border} rounded-2xl p-4 mt-2 space-y-3`}>
      <div className="flex items-center justify-between">
        <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider`}>
          Zero-based budget
        </div>
        {balanced ? (
          <div className="text-[11px] font-semibold text-emerald-500 flex items-center gap-1">
            <Check className="w-3 h-3" /> Fully allocated
          </div>
        ) : remaining > 0 ? (
          <div className="text-[11px] font-semibold text-amber-500 private-amount" tabIndex={0}>
            {fmt(remaining)} left to budget
          </div>
        ) : (
          <div className="text-[11px] font-semibold text-rose-500 private-amount" tabIndex={0}>
            {fmt(Math.abs(remaining))} over-allocated
          </div>
        )}
      </div>

      {/* Allocation bar — how much of your current income is planned
          for. The bar fills up as you allocate. Emerald when the
          allocation lands at ≤ income (the ZBB ideal — "fully
          allocated" reads GREEN, not red). Rose only when you've
          allocated MORE than you actually earn. */}
      {(() => {
        const overIncome = income > 0 && allocated > income;
        const incomeFillPct = income > 0
          ? Math.min(100, (allocated / income) * 100)
          : 0;
        return (
          <div>
            <div className="flex items-center justify-between text-[11px] mb-1">
              <div className="flex items-center gap-1 font-semibold text-emerald-500">
                <span className="w-2 h-2 rounded-full bg-emerald-500" /> Current income
              </div>
              <div className="private-amount" tabIndex={0}>
                {fmt(allocated)} <span className={theme.textSubtle}>/ {fmt(income)}</span>
              </div>
            </div>
            <div className={`relative h-2 rounded-full overflow-hidden ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
              <motion.div initial={{ width: 0 }} animate={{ width: `${incomeFillPct}%` }}
                transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
                className={`absolute inset-y-0 left-0 ${overIncome ? "bg-rose-500" : "bg-emerald-500"}`} />
            </div>
          </div>
        );
      })()}

      {/* Expected income bar — only when the user scheduled anything.
          Same fill semantics: violet when allocated <= expected (fine),
          rose when the allocation overshoots expected. */}
      {expected > 0 && (() => {
        const overExpected = allocated > expected;
        const expectedFillPct = expected > 0
          ? Math.min(100, (allocated / expected) * 100)
          : 0;
        return (
          <div>
            <div className="flex items-center justify-between text-[11px] mb-1">
              <div className="flex items-center gap-1 font-semibold text-violet-500">
                <span className="w-2 h-2 rounded-full bg-violet-500" /> Expected income
              </div>
              <div className="private-amount" tabIndex={0}>
                {fmt(allocated)} <span className={theme.textSubtle}>/ {fmt(expected)}</span>
              </div>
            </div>
            <div className={`relative h-2 rounded-full overflow-hidden ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
              <motion.div initial={{ width: 0 }} animate={{ width: `${expectedFillPct}%` }}
                transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
                className={`absolute inset-y-0 left-0 ${overExpected ? "bg-rose-500" : "bg-violet-500"}`} />
            </div>
          </div>
        );
      })()}

      {/* Usage — always shown; capped to 200% width so wildly over-budget
          setups still render without stretching layout. */}
      <div>
        <div className="flex items-center justify-between text-[11px] mb-1">
          <div className={`font-semibold ${usageOver ? "text-rose-500" : theme.textSubtle}`}>
            Budget usage
          </div>
          <div className={`font-semibold ${usageOver ? "text-rose-500" : theme.textSubtle} private-amount`} tabIndex={0}>
            {Math.round(usagePct)}% of {expected > 0 ? "expected" : "current"} income
          </div>
        </div>
        <div className={`relative h-1.5 rounded-full overflow-hidden ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
          <motion.div initial={{ width: 0 }} animate={{ width: `${Math.min(100, usagePct)}%` }}
            transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
            className={`absolute inset-y-0 left-0 ${usageOver ? "bg-rose-500" : "bg-violet-500"}`} />
        </div>
      </div>
    </div>
  );
}

// ── Suggested category chips (Feature 2) ───────────────────────────────────
function SuggestionChips({ suggestions, onPick, theme, darkMode }) {
  if (!suggestions || suggestions.length === 0) return null;
  return (
    <div>
      <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider flex items-center gap-1.5 mb-2`}>
        <Sparkles className="w-3 h-3 text-amber-500" /> Suggested
      </div>
      <div className="flex flex-wrap gap-1.5">
        {suggestions.map(s => {
          const Icon = CAT_ICONS[s.category] || Briefcase;
          const color = CAT_COLORS[s.category] || "#64748b";
          return (
            <button type="button" key={s.category} onClick={() => onPick(s.category)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-semibold border ${theme.border} ${theme.hover}`}>
              <Icon className="w-3.5 h-3.5" style={{ color }} />
              {s.category}
              <span className={`${theme.textSubtle} font-medium`}>· {fmtShort(s.total)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── Budget history dropdown ────────────────────────────────────────────────
// Sits to the left of "+ New Budget". Shows past period reset dates. Picking
// a past period switches the Budgets tab into a read-only "what was this
// period's outcome" view.
function BudgetHistoryDropdown({ theme, darkMode, history, open, onOpen, onClose,
                                historyIndex, onPick }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open, onClose]);

  const fmtRange = (s, e) => {
    const d1 = new Date(s), d2 = new Date(e);
    const sameYear = d1.getFullYear() === d2.getFullYear();
    const opt = (full) => ({ month: "short", day: "numeric", year: full ? "numeric" : undefined });
    return `${d1.toLocaleDateString(undefined, opt(false))} – ${d2.toLocaleDateString(undefined, opt(!sameYear))}`;
  };

  const activeLabel = historyIndex === null || !history
    ? "Current period"
    : history[historyIndex]?.isCurrent
      ? "Current period"
      : `Past · ${fmtRange(history[historyIndex].periodStart, history[historyIndex].periodEnd)}`;

  return (
    <div ref={ref} className="relative">
      <motion.button whileTap={{ scale: 0.96 }}
        onClick={() => (open ? onClose() : onOpen())}
        className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border ${theme.border} ${theme.surface} text-xs font-medium`}>
        <Calendar className="w-3.5 h-3.5" />
        <span className="hidden sm:inline truncate max-w-[180px]">{activeLabel}</span>
        <span className="sm:hidden">History</span>
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
      </motion.button>

      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            className={`absolute left-0 mt-2 w-72 z-30 ${theme.surface} border ${theme.border} rounded-xl shadow-xl overflow-hidden`}>
            <div className={`px-3 py-2 border-b ${theme.border} text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider`}>
              Budget periods
            </div>
            {!history ? (
              <div className={`px-3 py-4 text-xs ${theme.textSubtle} text-center`}>Loading…</div>
            ) : (() => {
              // Hide PAST periods that had zero budgets — navigating to one
              // currently triggers a framer-motion projection-corruption bug
              // (empty displayBudgets unmounts Reorder.Group, blanking
              // motion components on every other tab). Users with periods
              // that pre-date their first budget create can have many
              // empty past entries; without this filter the dropdown is
              // mostly landmines. The current period is always shown
              // regardless, since that's the active view, not a navigation
              // target.
              const visible = history
                .map((p, idx) => ({ p, idx }))
                .filter(({ p }) => p.isCurrent || p.budgets.length > 0);
              if (visible.length === 0) {
                return (
                  <div className={`px-3 py-4 text-xs ${theme.textSubtle} text-center`}>No periods yet</div>
                );
              }
              return (
                <div className="max-h-80 overflow-y-auto py-1">
                  {/* Current first (last in array since chronological).
                      Iterate over the filtered set but keep each entry's
                      ORIGINAL index so onPick still maps to the right
                      slot in BudgetsTab's history[] state. */}
                  {visible.slice().reverse().map(({ p, idx }) => {
                    const isPicked = historyIndex === idx
                      || (historyIndex === null && p.isCurrent);
                    return (
                      <button key={p.periodStart} onClick={() => onPick(p.isCurrent ? null : idx)}
                        className={`w-full text-left px-3 py-2 ${theme.hover} flex items-center justify-between gap-2 ${isPicked ? "bg-violet-500/10" : ""}`}>
                        <div className="min-w-0">
                          <div className={`text-sm font-medium ${isPicked ? "text-violet-500" : ""}`}>
                            {p.isCurrent ? "Current" : fmtRange(p.periodStart, p.periodEnd)}
                          </div>
                          <div className={`text-[10px] ${theme.textSubtle}`}>
                            Income <span className="private-amount" tabIndex={0}>{fmt(p.income)}</span> · {p.budgets.length} budget{p.budgets.length !== 1 ? "s" : ""}
                          </div>
                        </div>
                        {isPicked && <Check className="w-4 h-4 text-violet-500 flex-shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              );
            })()}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ── Single budget card (used inside Reorder.Item) ──────────────────────────
function BudgetCard({ b, theme, darkMode, onEdit, onDelete, reorderLocked,
                     expanded, transactions, onToggleExpand, readOnly = false }) {
  // Effective cap folds in any rollover_credit set by an automation rule
  // (rollover_unused_budget, seasonal_bump, move_budget_slack). Falls
  // back to `amount` for older server responses that don't send it, and
  // for historical snapshots (history view doesn't track rollover).
  const rolloverCredit = Number(b.rolloverCredit) || 0;
  const effectiveCap = Number(b.effectiveAmount)
    || Number(b.amount) + rolloverCredit
    || Number(b.amount);
  const pct = Math.min(100, (Number(b.spent) / effectiveCap) * 100);
  const over = pct >= 100;
  const isCardBudget = !!b.accountId;
  const displayName = isCardBudget ? (b.accountName || "Credit Card") : b.category;
  const Icon = isCardBudget ? CreditCard : (CAT_ICONS[b.category] || Briefcase);
  const color = isCardBudget ? "#f43f5e" : (CAT_COLORS[b.category] || "#64748b");

  const stopDrag = { onPointerDown: e => e.stopPropagation() };
  const loading = transactions === "loading";
  const txns = Array.isArray(transactions) ? transactions : [];

  return (
    <div className={`${theme.surface} border ${theme.border} rounded-2xl overflow-hidden`}>
      <div className="p-5">
        <div className="flex items-start justify-between mb-3 gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ backgroundColor: `${color}20` }}>
              <Icon className="w-4 h-4" style={{ color }} />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-sm truncate">{displayName}</div>
              <div className={`text-[11px] ${theme.textSubtle} mt-0.5`}>
                {fmtPeriodLabel(b.period, b.period_days)}
                {isCardBudget && <span className="text-rose-500"> · Card usage</span>}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            {!readOnly && (
              <>
                <button {...stopDrag} onClick={onEdit}
                  className={`p-1.5 rounded-lg ${theme.hover} ${theme.textSubtle}`}
                  title="Edit budget">
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button {...stopDrag} onClick={onDelete}
                  className={`p-1.5 rounded-lg ${theme.hover} text-rose-500`}
                  title="Delete budget">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            {!reorderLocked && !readOnly && (
              <div className={`p-1 ${theme.textSubtle}`} title="Drag to reorder">
                <GripVertical className="w-4 h-4" />
              </div>
            )}
          </div>
        </div>
        <div className={`flex justify-between text-sm mb-2 ${theme.textMuted}`}>
          <span>{fmt(b.spent)}</span>
          <span className="font-medium">
            {fmt(effectiveCap)}
            {Math.abs(rolloverCredit) >= 0.01 && (
              <span className={`ml-1 text-[10px] font-semibold uppercase tracking-wider ${
                rolloverCredit > 0
                  ? (darkMode ? "text-indigo-400" : "text-indigo-600")
                  : (darkMode ? "text-rose-400" : "text-rose-600")
              }`} title={rolloverCredit > 0
                ? `+${fmt(rolloverCredit)} added by an automation rule this period`
                : `${fmt(rolloverCredit)} shifted out by an automation rule`}>
                {rolloverCredit > 0 ? "+" : ""}{fmt(rolloverCredit)}
              </span>
            )}
          </span>
        </div>
        <ProgressBar value={pct} color={over ? "bg-rose-500" : pct > 80 ? "bg-amber-500" : "bg-emerald-500"} darkMode={darkMode} />
        <div className="flex items-center justify-between mt-1.5">
          {over
            ? <div className="text-xs text-rose-500 font-medium">Over by {fmt(Number(b.spent) - effectiveCap)}</div>
            : <div className={`text-xs ${theme.textSubtle}`}>{fmt(effectiveCap - Number(b.spent))} left</div>
          }
          {/* Show-transactions toggle */}
          <button {...stopDrag} onClick={onToggleExpand}
            className={`flex items-center gap-1 text-[11px] font-medium ${theme.textSubtle} hover:text-violet-500`}>
            {expanded ? "Hide" : "Show"} transactions
            <ChevronRight className={`w-3 h-3 transition-transform ${expanded ? "rotate-90" : ""}`} />
          </button>
        </div>
      </div>

      {/* Expanded transactions list (Feature 1) */}
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className={`border-t ${theme.border} overflow-hidden`}>
            {loading ? (
              <div className={`px-5 py-4 text-xs ${theme.textSubtle} text-center`}>Loading…</div>
            ) : txns.length === 0 ? (
              <div className={`px-5 py-4 text-xs ${theme.textSubtle} text-center`}>
                No transactions in this period yet.
              </div>
            ) : (
              <div className={`divide-y ${theme.divide} max-h-72 overflow-y-auto`}>
                {txns.map(t => {
                  const TIcon = CAT_ICONS[t.category] || Briefcase;
                  const tColor = CAT_COLORS[t.category] || "#64748b";
                  return (
                    <div key={t.id} className="flex items-center gap-3 px-5 py-2.5">
                      <div className={`w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
                        <TIcon className="w-3.5 h-3.5" style={{ color: tColor }} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <div className="font-medium text-xs truncate">{t.merchant}</div>
                          <PendingPill pending={t.pending} darkMode={darkMode} size="xs" />
                          {t.isCredit && (
                            <span
                              className={`flex-shrink-0 px-1.5 py-[1px] rounded-full text-[9px] font-semibold uppercase tracking-wider ${darkMode ? "bg-rose-500/20 text-rose-300" : "bg-rose-100 text-rose-600"}`}
                              title="This row is on a credit-card account. It counts toward this budget because 'Include credit-card transactions in category budgets' is on in Settings."
                            >
                              Credit
                            </span>
                          )}
                        </div>
                        <div className={`text-[10px] ${theme.textSubtle}`}>{t.date} · <span className="private-name" tabIndex={0}>{t.accountName || "—"}</span></div>
                      </div>
                      <div className="font-semibold text-xs flex-shrink-0 private-amount" tabIndex={0}>
                        −{fmt(Math.abs(Number(t.amount)))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ── BudgetsTab — the tab itself ──────────────────────────────────────
function BudgetsTab({ theme, darkMode, toast }) {
  const { user: authUser } = useAuth();
  // weekStart drives the tracker sheet's "Weekly · Resets every Xday" subtitle.
  const trackerPeriods = useMemo(
    () => getBudgetPeriods(Number(authUser?.week_start) || 0),
    [authUser?.week_start]
  );
  // refreshAll kept for the budget-delete handler (load-bearing timing
  // comment near it). Budget create / tracker save / reorder-error use
  // the narrower refreshBudgets which fetches budgets + trackers +
  // suggestions only (3 endpoints vs 15).
  const {
    budgets, categories, accounts, trackers, budgetSuggestions,
    refreshAll, refreshBudgets,
  } = useData();
  const [showAdd, setShowAdd] = useState(false);           // Add/Edit budget sheet
  const [editing, setEditing] = useState(null);            // budget being edited, or null
  const [adding, setAdding] = useState(false);
  const [trackerSheet, setTrackerSheet] = useState(null);  // {kind: 'income'|'credit', ...} or null
  const [savingTracker, setSavingTracker] = useState(false);
  // Reorder is LOCKED by default — user toggles the lock icon to allow drag.
  // Prevents accidental drags while scrolling on mobile.
  const [reorderLocked, setReorderLocked] = useState(true);
  // Per-budget transactions expand state (Feature 1)
  const [expandedId, setExpandedId] = useState(null);
  const [budgetTxns, setBudgetTxns] = useState({}); // { [budgetId]: Transaction[] | "loading" }
  // Invalidate cached per-budget transaction lists whenever the
  // include_credit_in_budgets toggle flips — otherwise a user who
  // turns it on mid-session keeps seeing the pre-toggle rows
  // (without the rose Credit pill or the credit-account swipes).
  useEffect(() => {
    setBudgetTxns({});
  }, [authUser?.include_credit_in_budgets]);
  // Budget history (read-only past periods)
  const [history, setHistory] = useState(null);      // [{periodStart, periodEnd, isCurrent, income, budgets:[...]}]
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyIndex, setHistoryIndex] = useState(null); // null = current; number = index into history
  // Bounds-check historyIndex so a stale index (e.g. after history reloads
  // with fewer entries) can't lock the UI into an empty read-only screen
  // with no way back to the current period.
  const viewingHistory =
    historyIndex !== null
    && Array.isArray(history)
    && historyIndex >= 0
    && historyIndex < history.length
    && !history[historyIndex]?.isCurrent;
  // Ordered LIST OF BUDGET IDS (not budget objects) for Reorder.Group.
  //
  // Why IDs, not objects: Reorder.Group tracks items via reference
  // identity of the `values` array entries. When refreshAll re-fetches
  // /budgets after a delete, EVERY budget object gets a fresh reference
  // even if its contents are identical. Reorder.Group interpreted that
  // as "all items are new" and remounted the entire Reorder.Item
  // subtree, flooding framer-motion's global projection tracker. That
  // corruption is what stuck motion.div's on other tabs at opacity:0
  // after any budget delete — matches CLAUDE.md's documented failure
  // mode but comes from a different mechanism than the empty-values
  // case earlier fixes targeted.
  //
  // Primitive numbers have stable === across renders regardless of
  // source, so the values array only changes when actual reorder /
  // delete happens.
  const [orderedIds, setOrderedIds] = useState(() => budgets.map(b => b.id));
  // Sync from the server whenever the id-SET changes (add or delete),
  // preserving the user's current drag order for surviving items.
  useEffect(() => {
    const serverIds = budgets.map(b => b.id);
    setOrderedIds(prev => {
      const serverSet = new Set(serverIds);
      // Keep prior order for ids that still exist, then append any
      // brand-new ones the server introduced.
      const kept = prev.filter(id => serverSet.has(id));
      const additions = serverIds.filter(id => !prev.includes(id));
      const merged = [...kept, ...additions];
      // Only trigger a re-render if the id sequence actually differs;
      // otherwise we'd churn Reorder.Group's values array for no
      // reason (the whole point of this refactor).
      if (merged.length === prev.length && merged.every((id, i) => id === prev[i])) return prev;
      return merged;
    });
  }, [budgets]);
  const budgetsById = useMemo(
    () => new Map((budgets || []).map(b => [b.id, b])),
    [budgets]
  );
  // Materialised list — used for length checks, empty-state, zero-based
  // summary math, etc. Filter is defensive against a stale id lingering
  // in orderedIds for one render before the sync effect runs.
  const ordered = useMemo(
    () => orderedIds.map(id => budgetsById.get(id)).filter(Boolean),
    [orderedIds, budgetsById]
  );

  // Once Reorder.Group has been mounted with items in this session, keep it
  // mounted for the rest of the session even if the user deletes the last
  // budget. Unmounting a populated Reorder.Group tears down framer-motion's
  // global projection state and freezes motion components on every OTHER
  // tab at opacity:0 — user reported exactly this after deleting the only
  // budget on the current period. Mounting a Reorder.Group with empty
  // values *from the start* has its own corruption pattern (7ceb435,
  // reverted), which is why we still gate the initial mount on
  // ordered.length > 0.
  const hasMountedReorderRef = useRef(false);
  if (ordered.length > 0) hasMountedReorderRef.current = true;
  const keepReorderMounted = hasMountedReorderRef.current;

  const [form, setForm] = useState({
    kind: "category",
    category: "",
    custom: "",
    accountId: "",
    amount: "",
    period: "monthly",
    periodDays: 7,
    periodStart: new Date().toISOString().slice(0, 10),
  });

  const isCustomCat = form.category === "__custom__";
  const isCustomPeriod = form.period === "custom";
  const isCC = form.kind === "creditcard";
  const isEditing = !!editing;

  const allCats = useMemo(() =>
    (categories && categories.length > 0)
      ? categories.map(c => c.name)
      : Object.keys(CAT_COLORS),
    [categories]
  );

  const creditCards = useMemo(() =>
    accounts.filter(a => a.type === "credit"),
    [accounts]
  );

  const resetForm = () => {
    setEditing(null);
    setForm({
      kind: "category", category: "", custom: "", accountId: "",
      amount: "", period: "monthly", periodDays: 7,
      periodStart: new Date().toISOString().slice(0, 10),
    });
  };

  const openEdit = (b) => {
    setEditing(b);
    setForm({
      kind: b.accountId ? "creditcard" : "category",
      category: b.category,
      custom: "",
      accountId: b.accountId ? String(b.accountId) : "",
      amount: String(b.amount),
      period: b.period || "monthly",
      periodDays: b.period_days || 30,
      periodStart: b.period_start
        ? new Date(b.period_start).toISOString().slice(0, 10)
        : new Date().toISOString().slice(0, 10),
    });
    setShowAdd(true);
  };

  const submit = async (e) => {
    e.preventDefault();
    setAdding(true);
    try {
      const payload = {
        amount: Number(form.amount),
        period: form.period,
        period_start: isCustomPeriod ? form.periodStart : null,
        period_days:  isCustomPeriod ? Number(form.periodDays) : null,
      };
      if (isEditing) {
        await api.updateBudget(editing.id, payload);
        toast?.("Budget updated", "success");
      } else {
        if (isCC) {
          if (!form.accountId) { toast?.("Pick a credit card", "error"); return; }
          const acct = accounts.find(a => String(a.id) === String(form.accountId));
          payload.account_id = Number(form.accountId);
          payload.category = `card:${acct?.name || form.accountId}`;
        } else {
          const finalCat = isCustomCat ? form.custom.trim() : form.category;
          if (!finalCat) { toast?.("Pick a category", "error"); return; }
          payload.category = finalCat;
        }
        await api.createBudget(payload);
        toast?.("Budget created", "success");
      }
      setShowAdd(false);
      resetForm();
      // Budget create / update only affects budgets + trackers + suggestions.
      refreshBudgets();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setAdding(false); }
  };

  // Reorder receives the fresh order of IDs (Reorder.Group emits the
  // new `values` array). Optimistic-set locally, persist to server.
  const onReorder = async (nextIds) => {
    setOrderedIds(nextIds);
    try {
      await api.reorderBudgets(nextIds);
    } catch {
      toast?.("Couldn't save order — refreshing", "error");
      // Reorder failure — restore server-authoritative order via budgets refresh only.
      refreshBudgets();
    }
  };

  // Budget delete now goes through a themed ConfirmDialog instead of
  // window.confirm. The native browser confirm blends into the chrome
  // and is easy to miss-click; an in-app modal makes it obvious that a
  // destructive action is about to happen, and lets us spell out
  // exactly what's preserved (history) vs lost (the live budget).
  const [confirmDelete, setConfirmDelete] = useState(null); // budget object or null
  // Holds the timeout scheduled by performDeleteBudget so we can cancel it
  // if BudgetsTab unmounts before it fires. See the fire-site comment for
  // why cancelling matters.
  const refreshTimerRef = useRef(null);
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, []);
  const [deletingBudget, setDeletingBudget] = useState(false);
  const deleteBudget = (b) => setConfirmDelete(b);
  const performDeleteBudget = async () => {
    if (!confirmDelete) return;
    setDeletingBudget(true);
    const budgetId = confirmDelete.id;
    try {
      await api.deleteBudget(budgetId);
      toast?.("Budget removed", "success");
      // Optimistic local removal — Budgets tab shows N-1 items
      // immediately without waiting for a refetch.
      setOrderedIds(prev => prev.filter(id => id !== budgetId));
      setConfirmDelete(null);
      // Cancel any prior queued refresh (rapid multi-delete).
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      // Schedule the cross-tab data refresh, BUT cancel it if the user
      // leaves Budgets before it fires (cleanup effect below). Rationale:
      // the refresh cascade is 14 setState calls firing over ~500ms.
      // If those land while a destination tab is mid-mount-animation,
      // framer-motion 11.3 sometimes fails to commit its "hidden →
      // visible" variant transition and leaves the motion.div's stuck
      // at opacity:0 — the bug reproduced consistently every previous
      // attempt tried to isolate. Cancelling on unmount trades stale
      // data on other tabs (until the next natural refresh) for a
      // guaranteed stable animation state. F5 fixes the staleness;
      // no fix has fixed the freeze.
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        refreshAll();
      }, 400);
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally {
      setDeletingBudget(false);
    }
  };

  // Feature 1: tap a budget → see contributing transactions.
  // Cache key includes the period so switching to a different history
  // window for the same budget reloads instead of showing stale data.
  const txCacheKey = (b) =>
    `${b.id}__${b.__periodStart || "current"}__${b.__periodEnd || ""}`;
  const toggleExpand = async (b) => {
    const key = txCacheKey(b);
    if (expandedId === b.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(b.id);
    if (budgetTxns[key]) return; // cached for this budget+period
    setBudgetTxns(prev => ({ ...prev, [key]: "loading" }));
    try {
      const params = (b.__periodStart && b.__periodEnd)
        ? { periodStart: b.__periodStart, periodEnd: b.__periodEnd }
        : {};
      const rows = await api.getBudgetTransactions(b.id, params);
      setBudgetTxns(prev => ({ ...prev, [key]: rows }));
    } catch (e) {
      setBudgetTxns(prev => ({ ...prev, [key]: [] }));
      toast?.("Failed to load transactions: " + (e.message || ""), "error");
    }
  };

  // Lazy-load history when the dropdown is opened the first time
  const loadHistory = useCallback(async () => {
    try {
      const rows = await api.getBudgetHistory(12);
      setHistory(rows);
    } catch (e) {
      toast?.("Failed to load history: " + (e.message || ""), "error");
    }
  }, [toast]);

  // When history is selected (past period), derive the budget display rows from it.
  // The cadence label is sourced from the income tracker (master period) so the
  // card's "Weekly / Bi-weekly / Every Nd" subtitle matches what's actually
  // driving the window — not a hard-coded "Monthly" default.
  const historicalBudgets = useMemo(() => {
    if (!viewingHistory || historyIndex === null) return null;
    if (historyIndex < 0 || historyIndex >= (history?.length || 0)) return null;
    const snap = history[historyIndex];
    if (!snap) return null;
    const masterPeriod = trackers?.income?.period || "monthly";
    const masterDays   = trackers?.income?.periodDays || null;
    return snap.budgets.map(b => ({
      id: b.id, category: b.category, amount: b.amount,
      accountId: b.accountId, accountName: b.accountName,
      sortOrder: b.sortOrder, spent: b.spent,
      period: masterPeriod, period_days: masterDays,
      __periodStart: snap.periodStart, __periodEnd: snap.periodEnd, // for tx lookup
    }));
  }, [viewingHistory, historyIndex, history, trackers]);

  // Reset expansion when switching periods so we don't show stale txns
  useEffect(() => { setExpandedId(null); setBudgetTxns({}); }, [historyIndex]);

  const saveTracker = async (e) => {
    e.preventDefault();
    if (!trackerSheet) return;
    setSavingTracker(true);
    try {
      const k = trackerSheet.kind; // 'income' | 'credit'
      const data = {
        [`${k}_period`]: trackerSheet.period,
        [`${k}_period_days`]: trackerSheet.period === "custom" ? Number(trackerSheet.periodDays) : null,
        [`${k}_period_start`]: trackerSheet.period === "custom" ? trackerSheet.periodStart : null,
      };
      await api.updateTrackerSettings(data);
      toast?.("Saved", "success");
      setTrackerSheet(null);
      // Tracker config change affects budgets' zero-based bar basis +
      // credit tracker aggregation — refreshBudgets covers both.
      refreshBudgets();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setSavingTracker(false); }
  };

  const inputCls = `w-full px-3 py-2.5 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0 flex-shrink">
          {/* History dropdown */}
          <BudgetHistoryDropdown
            theme={theme} darkMode={darkMode}
            history={history}
            open={historyOpen}
            onOpen={async () => {
              if (!history) await loadHistory();
              setHistoryOpen(true);
            }}
            onClose={() => setHistoryOpen(false)}
            historyIndex={historyIndex}
            onPick={(idx) => { setHistoryIndex(idx); setHistoryOpen(false); }}
          />
          <p className={`text-sm ${theme.textSubtle} min-w-0 truncate`}>
            {viewingHistory ? (
              <span className="font-semibold text-amber-500">
                Viewing past period — read only
              </span>
            ) : (
              <>
                {budgets.length} budget{budgets.length !== 1 ? "s" : ""}
                {budgets.length > 1 && !reorderLocked && (
                  <span className="ml-1.5 text-violet-500 font-medium">· drag to reorder</span>
                )}
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {/* Lock / unlock reorder — disabled in history view */}
          {budgets.length > 1 && (
            <motion.button whileTap={{ scale: 0.92 }}
              onClick={() => setReorderLocked(v => !v)}
              disabled={viewingHistory}
              title={viewingHistory ? "Locked — viewing past period"
                    : reorderLocked ? "Unlock to reorder budgets" : "Lock to prevent reordering"}
              className={`p-2 rounded-xl border ${theme.border} disabled:opacity-40 ${
                reorderLocked || viewingHistory
                  ? `${theme.surface} ${theme.textSubtle}`
                  : (darkMode ? "bg-violet-500/15 text-violet-400 border-violet-500/40"
                              : "bg-violet-50 text-violet-600 border-violet-200")
              }`}>
              {(reorderLocked || viewingHistory)
                ? <Lock className="w-4 h-4" />
                : <Unlock className="w-4 h-4" />
              }
            </motion.button>
          )}
          <motion.button whileTap={{ scale: 0.95 }}
            onClick={() => { resetForm(); setShowAdd(true); }}
            disabled={viewingHistory}
            title={viewingHistory ? "Disabled — viewing past period" : ""}
            className="bg-violet-500 hover:bg-violet-600 text-white px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-1.5 shadow-sm shadow-violet-500/30 disabled:opacity-40 disabled:cursor-not-allowed">
            <Plus className="w-4 h-4" /> New Budget
          </motion.button>
        </div>
      </div>

      {/* Income tracker — pinned at top, always shown.
          In history view: the displayed total swaps to the snapshot income
          for the period being viewed (the value already returned by
          GET /budgets/history and shown in the dropdown rows), and the
          tap-to-configure action is disabled so the user can't accidentally
          edit their period settings while reviewing the past. The period
          label itself stays as the live master cadence — past income
          snapshots were computed against the user's current cadence, so
          that's still the accurate label for them. */}
      <IncomeTracker
        tracker={viewingHistory && history?.[historyIndex]
          ? { ...trackers?.income, total: history[historyIndex].income }
          : trackers?.income}
        theme={theme} darkMode={darkMode}
        readOnly={viewingHistory}
        onConfigure={() => setTrackerSheet({
          kind: "income",
          period: trackers?.income?.period || "monthly",
          periodDays: trackers?.income?.periodDays || 7,
          // Use the user's STORED anchor (e.g. "every Tuesday from 2026-01-13"),
          // not today. Without this the form would reset to today every open.
          periodStart: trackers?.income?.periodAnchor || new Date().toISOString().slice(0, 10),
        })} />

      {/* Credit tracker — only if credit account(s) exist.
          In history view we don't snapshot credit-card usage (out of scope
          for budget history), so the displayed total stays as current live
          usage. We still lock period editing to match the income tracker's
          read-only behavior in past-period view. */}
      {trackers?.credit && (
        <CreditTracker tracker={trackers.credit} theme={theme} darkMode={darkMode}
          readOnly={viewingHistory}
          onConfigure={() => setTrackerSheet({
            kind: "credit",
            period: trackers.credit.period || "monthly",
            periodDays: trackers.credit.periodDays || 7,
            periodStart: trackers.credit.periodAnchor || new Date().toISOString().slice(0, 10),
          })} />
      )}

      {/* Reorderable budgets — or read-only past period view.
          ─────────────────────────────────────────────────────
          The history view is rendered as a COMPLETELY SEPARATE subtree
          of plain BudgetCards (no Reorder.Group involvement). The
          current-period Reorder.Group below stays mounted with the same
          `values={ordered}` prop the whole time and just gets CSS-hidden
          when the user is in history view.

          Why this matters: every previous structural attempt either
          unmounted Reorder.Group (the original 7acf64a bug — leaves
          orphan projection nodes in framer-motion's global tracker and
          freezes motion components on other tabs at opacity:0), or
          mounted it with empty values, or transitioned its `values`
          from one set of object references to a totally different set
          (current → historical), which framer-motion's projection
          reconciler treats as a mass unmount+remount and corrupts state
          the same way. This structure does none of those things:
          Reorder.Group is invariant — same component, same `values`
          identity, same children — across the whole BudgetsTab session.
          It only unmounts when BudgetsTab itself unmounts on tab
          switch.

          The empty-state card for the CURRENT period (fresh user with
          no budgets) is preserved as the safe original path —
          Reorder.Group is simply not mounted in that case. Mounting
          Reorder.Group with empty values from the start was its own
          source of corruption in commit 7ceb435 (reverted), so we
          keep the established "don't mount when ordered=[]" pattern. */}

      {/* Current period empty state — shown when the user has never had a
          budget in this session. Once Reorder.Group has mounted (keep-
          mounted latch below), the empty state is rendered *inside* that
          block instead so we don't have to tear down and rebuild the
          motion tree when the user deletes their last budget. */}
      {!viewingHistory && ordered.length === 0 && !keepReorderMounted && (
        <div className={`${theme.surface} border-2 border-dashed ${darkMode ? "border-slate-700" : "border-slate-300"} rounded-2xl p-12 text-center`}>
          <PieChartIcon className={`w-12 h-12 ${theme.textSubtle} mx-auto mb-3`} />
          <p className={`${theme.textMuted} mb-4 text-sm`}>
            No budgets yet. Track spending by category or cap credit-card usage.
          </p>
          <motion.button whileTap={{ scale: 0.97 }}
            onClick={() => { resetForm(); setShowAdd(true); }}
            className="bg-violet-500 text-white px-4 py-2 rounded-xl text-sm font-semibold">
            Create your first budget
          </motion.button>
        </div>
      )}

      {/* Current period Reorder.Group. First-mounted only when ordered.length
          becomes > 0; from then on it stays mounted for the session even if
          the user deletes every budget — see hasMountedReorderRef above for
          why. CSS-hidden while viewing history so its framer-motion
          projection state is never disturbed mid-session. The `values`
          prop is permanently `ordered` — history view does NOT rebind it. */}
      {keepReorderMounted && (
        <div className={viewingHistory ? "hidden" : ""}>
          <LayoutGroup id="budgets-reorder">
            <Reorder.Group axis="y"
              values={orderedIds}
              onReorder={onReorder}
              className="space-y-3">
              {orderedIds.map(id => {
                const b = budgetsById.get(id);
                if (!b) return null;
                const lockDrag = reorderLocked;
                return (
                  <Reorder.Item key={id} value={id}
                    dragListener={!lockDrag}
                    whileDrag={{ scale: 1.02, zIndex: 50 }}
                    className={lockDrag ? "" : "cursor-grab active:cursor-grabbing touch-none"}>
                    <BudgetCard b={b} theme={theme} darkMode={darkMode}
                      reorderLocked={lockDrag}
                      readOnly={false}
                      expanded={expandedId === b.id}
                      transactions={budgetTxns[txCacheKey(b)]}
                      onToggleExpand={() => toggleExpand(b)}
                      onEdit={() => openEdit(b)}
                      onDelete={() => deleteBudget(b)} />
                  </Reorder.Item>
                );
              })}
            </Reorder.Group>
          </LayoutGroup>
          {/* Post-delete empty state: Reorder.Group stays mounted (see
              hasMountedReorderRef) but has no children. Show the CTA as a
              sibling inside the same wrapper so the layout matches the
              original empty-state placement without ever unmounting the
              motion tree. */}
          {ordered.length === 0 && !viewingHistory && (
            <div className={`${theme.surface} border-2 border-dashed ${darkMode ? "border-slate-700" : "border-slate-300"} rounded-2xl p-12 text-center`}>
              <PieChartIcon className={`w-12 h-12 ${theme.textSubtle} mx-auto mb-3`} />
              <p className={`${theme.textMuted} mb-4 text-sm`}>
                No budgets yet. Track spending by category or cap credit-card usage.
              </p>
              <motion.button whileTap={{ scale: 0.97 }}
                onClick={() => { resetForm(); setShowAdd(true); }}
                className="bg-violet-500 text-white px-4 py-2 rounded-xl text-sm font-semibold">
                Create your first budget
              </motion.button>
            </div>
          )}
        </div>
      )}

      {/* History view — plain BudgetCards in a regular div, completely
          outside Reorder.Group. With the adeaaa9 dropdown filter, the
          user can't navigate to an empty past period, so historicalBudgets
          is always populated here. Defensive `.length > 0` guard just in
          case some edge case slips through. */}
      {viewingHistory && (historicalBudgets || []).length > 0 && (
        <div className="space-y-3">
          {historicalBudgets.map(b => (
            <BudgetCard key={b.id} b={b} theme={theme} darkMode={darkMode}
              reorderLocked={true}
              readOnly={true}
              expanded={expandedId === b.id}
              transactions={budgetTxns[txCacheKey(b)]}
              onToggleExpand={() => toggleExpand(b)} />
          ))}
        </div>
      )}

      {/* Zero-budget summary — mirrors the income tracker. In history view,
          income comes from the snapshot and allocated is the sum of the
          snapshotted budget caps for that period, so the bar reflects the
          past balance rather than today's. */}
      <ZeroBudgetSummary
        zb={viewingHistory && history?.[historyIndex]
          ? (() => {
              const snap = history[historyIndex];
              const income = Number(snap.income || 0);
              const allocated = (snap.budgets || [])
                .reduce((s, b) => s + Number(b.amount || 0), 0);
              return { income, allocated, remaining: income - allocated };
            })()
          : trackers?.zeroBudget}
        theme={theme} darkMode={darkMode} />

      {/* Tracker period sheet */}
      <Sheet open={!!trackerSheet} onClose={() => setTrackerSheet(null)}
        title={trackerSheet?.kind === "income" ? "Income Tracker" : "Credit Tracker"} theme={theme}>
        {trackerSheet && (
          <form onSubmit={saveTracker} className="space-y-4">
            <p className={`text-xs ${theme.textSubtle}`}>
              {trackerSheet.kind === "income"
                ? "Tracks the sum of positive transactions (income) over the period below."
                : "Tracks the total expenses across all your credit cards over the period below."}
            </p>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Reset every</label>
              <div className="grid grid-cols-2 gap-2">
                {trackerPeriods.map(p => {
                  const active = trackerSheet.period === p.id;
                  return (
                    <button type="button" key={p.id} onClick={() => setTrackerSheet({ ...trackerSheet, period: p.id })}
                      className={`px-3 py-2 rounded-xl text-xs font-semibold text-left border transition ${
                        active
                          ? (darkMode ? "border-violet-500 bg-violet-500/10 text-violet-400" : "border-violet-500 bg-violet-50 text-violet-700")
                          : `${theme.border} ${theme.textMuted}`
                      }`}>
                      <div>{p.label}</div>
                      <div className={`text-[10px] font-normal mt-0.5 ${active ? "" : theme.textSubtle}`}>{p.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>
            {trackerSheet.period === "custom" && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Every N days</label>
                  <input type="number" min="1" step="1" required value={trackerSheet.periodDays}
                    onChange={e => setTrackerSheet({ ...trackerSheet, periodDays: e.target.value })}
                    className={inputCls} />
                </div>
                <div>
                  <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Starting on</label>
                  <input type="date" required value={trackerSheet.periodStart}
                    onChange={e => setTrackerSheet({ ...trackerSheet, periodStart: e.target.value })}
                    className={inputCls} />
                </div>
              </div>
            )}
            <div className="flex gap-2 pt-2">
              <button type="button" onClick={() => setTrackerSheet(null)}
                className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>
                Cancel
              </button>
              <motion.button whileTap={{ scale: 0.97 }} type="submit" disabled={savingTracker}
                className="flex-1 bg-violet-500 hover:bg-violet-600 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60">
                {savingTracker ? "Saving…" : "Save"}
              </motion.button>
            </div>
          </form>
        )}
      </Sheet>

      {/* Delete budget confirmation. The name is computed at render time
          off `confirmDelete` so the modal shows the right budget even
          if the underlying budgets array changes mid-confirm. */}
      <ConfirmDialog
        open={!!confirmDelete}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={performDeleteBudget}
        theme={theme} darkMode={darkMode}
        busy={deletingBudget}
        title="Delete this budget?"
        message={confirmDelete && (
          confirmDelete.accountId
            ? `"${confirmDelete.accountName || "Credit Card"}" card-usage budget will be removed. Past period history stays intact.`
            : `"${confirmDelete.category}" budget will be removed. Past period history stays intact.`
        )}
        confirmLabel="Delete budget"
      />

      {/* New / Edit budget sheet */}
      <Sheet open={showAdd} onClose={() => { setShowAdd(false); resetForm(); }}
        title={isEditing ? "Edit Budget" : "New Budget"} theme={theme}>
        <form onSubmit={submit} className="space-y-4">
          {/* Kind toggle (locked when editing — kind/category/account can't be changed) */}
          {!isEditing && (
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Type</label>
              <div className={`flex p-1 rounded-xl ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
                <button type="button" onClick={() => setForm({ ...form, kind: "category" })}
                  className={`flex-1 py-2 rounded-lg text-sm font-semibold transition ${
                    !isCC ? (darkMode ? "bg-slate-900 shadow text-violet-400" : "bg-white shadow text-violet-600") : theme.textMuted
                  }`}>
                  Category
                </button>
                <button type="button" onClick={() => setForm({ ...form, kind: "creditcard" })}
                  disabled={creditCards.length === 0}
                  className={`flex-1 py-2 rounded-lg text-sm font-semibold transition disabled:opacity-40 ${
                    isCC ? (darkMode ? "bg-slate-900 shadow text-rose-400" : "bg-white shadow text-rose-600") : theme.textMuted
                  }`}>
                  Credit Card
                </button>
              </div>
              {isCC && creditCards.length === 0 && (
                <p className={`text-xs ${theme.textSubtle} mt-1.5`}>No credit card accounts yet.</p>
              )}
              {!isCC && (
                <p className={`text-xs ${theme.textSubtle} mt-1.5`}>Credit card transactions are excluded from category budgets.</p>
              )}
            </div>
          )}

          {/* Suggestions chips (Feature 2) — only for new category-based budgets */}
          {!isEditing && !isCC && budgetSuggestions.length > 0 && (
            <SuggestionChips
              suggestions={budgetSuggestions}
              onPick={(c) => setForm({ ...form, category: c, custom: "" })}
              theme={theme} darkMode={darkMode}
            />
          )}

          {/* Target picker — only shown when creating (can't change after) */}
          {isEditing ? (
            <div className={`${theme.surface} border ${theme.border} rounded-xl px-3 py-2.5`}>
              <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider`}>
                {editing.accountId ? "Credit card" : "Category"}
              </div>
              <div className="text-sm font-semibold mt-0.5">
                {editing.accountId ? (editing.accountName || "Credit Card") : editing.category}
              </div>
            </div>
          ) : isCC ? (
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Credit card</label>
              <select required value={form.accountId} onChange={e => setForm({ ...form, accountId: e.target.value })} className={inputCls}>
                <option value="">Pick a card…</option>
                {creditCards.map(a => (
                  <option key={a.id} value={a.id}>{a.name}{a.institution ? ` · ${a.institution}` : ""}</option>
                ))}
              </select>
            </div>
          ) : (
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Category</label>
              <select required value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} className={inputCls}>
                <option value="">Pick category…</option>
                {allCats.map(c => <option key={c} value={c}>{c}</option>)}
                <option value="__custom__">+ Custom…</option>
              </select>
              {isCustomCat && (
                <input value={form.custom} onChange={e => setForm({ ...form, custom: e.target.value })}
                  placeholder="Custom category name" required autoFocus
                  className={`${inputCls} mt-2`} />
              )}
            </div>
          )}

          {/* Amount */}
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>Amount</label>
            <input type="number" min="0" step="0.01" required value={form.amount}
              onChange={e => setForm({ ...form, amount: e.target.value })}
              placeholder="0.00" className={inputCls} />
          </div>

          {/* Period info — all budgets now follow the Income tracker's cycle */}
          <div className={`${darkMode ? "bg-violet-500/10" : "bg-violet-50"} rounded-xl px-3 py-2.5 flex items-start gap-2`}>
            <Calendar className="w-4 h-4 text-violet-500 flex-shrink-0 mt-0.5" />
            <div className="text-xs">
              <div className="font-semibold text-violet-700 dark:text-violet-400">
                Resets {fmtCadence(trackers?.income?.period, trackers?.income?.periodDays)}
              </div>
              <div className={`${theme.textSubtle} mt-0.5`}>
                All budgets follow the Income tracker schedule. Change the reset
                cadence by tapping the Income card.
              </div>
            </div>
          </div>

          <div className="flex gap-2 pt-2">
            <button type="button" onClick={() => { setShowAdd(false); resetForm(); }}
              className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>
              Cancel
            </button>
            <motion.button whileTap={{ scale: 0.97 }} type="submit" disabled={adding}
              className="flex-1 bg-violet-500 hover:bg-violet-600 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60">
              {adding ? "Saving…" : (isEditing ? "Save changes" : "Create budget")}
            </motion.button>
          </div>
        </form>
      </Sheet>
    </div>
  );
}

export { BudgetsTab };
