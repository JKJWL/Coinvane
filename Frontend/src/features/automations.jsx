// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Automations feature - the Rules + History tabs plus every builder
// piece. Extracted verbatim from App.jsx; prop signatures unchanged.
//
// In source order below:
//   ACTION_CATEGORIES / ACTION_PRIORITY / TRIGGER_PRIORITY  taxonomy
//                       consts used by the rule builder's cascading
//                       + Add action menu and the "Recommended order"
//                       sort.
//   ActionAddMenu       cascading category -> action picker for the
//                       rule builder's + Add button. Uses createPortal
//                       to break out of the Sheet's overflow.
//   ActionParamsEditor  switch over 20+ action kinds; each kind renders
//                       its own tiny param form.
//   TRIGGER_LABELS / OP_LABELS / FIELD_LABELS  humanised-label maps for
//                       the Rules list row.
//   AutomationsPanel    the tab itself; Rules + History subpages,
//                       desktop-only editing, mobile view-only toggle.
//   ACTION_META         per-action-kind { label, defaults, preferredTrigger }.
//                       Consumed by both the + Add menu and the builder's
//                       action-row renderer.
//   RuleBuilderSheet    the create/edit rule sheet. Hosts ActionAddMenu +
//                       ActionParamsEditor for each action in the rule.
//
// Public export: AutomationsPanel (sole external consumer: Shell).

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import {
  Target, X, Trash2, AlertCircle, Plus, Pencil, Sparkles,
  ChevronRight, Split,
} from "lucide-react";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import { useToast, ConfirmDialog } from "../components/overlays.jsx";
import { CAT_COLORS } from "../constants/categories.js";
import { Sheet } from "../components/Sheet.jsx";

// ─── Action taxonomy ─────────────────────────────────────────────────────────
// Groups the 22 actions into six navigable categories. The rule builder's
// + Add action dropdown uses this table for its cascading menu (categories
// on the left, actions on the right when a category is hovered/clicked)
// and the "Recommended order" button uses ACTION_PRIORITY to sort rules
// within their trigger group.
//
// Keep an action referenced in EXACTLY ONE category — a duplicate would
// appear twice in the menu and the sort would use whichever category
// listed it last.
const ACTION_CATEGORIES = [
  {
    id: "hygiene",
    label: "Transaction hygiene",
    description: "Categorize, tag, or split incoming transactions.",
    kinds: ["mark_as_transfer", "flag_duplicate", "set_category", "add_note", "split_txn"],
  },
  {
    id: "alerts",
    label: "Alerts",
    description: "Notify when something crosses a threshold.",
    kinds: [
      "notify_low_balance", "notify_cc_utilization",
      "notify_scheduled_miss", "notify_unusually_large_txn",
      "burn_rate_alarm",
    ],
  },
  {
    id: "budget",
    label: "Budget adjustments",
    description: "Shift or roll over budget caps between periods.",
    kinds: ["rollover_unused_budget", "seasonal_bump", "move_budget_slack"],
  },
  {
    id: "savings",
    label: "Savings & goals",
    description: "Contribute or sweep money into a goal.",
    kinds: ["contribute_to_goal_pct", "sweep_to_goal", "round_up_to_goal", "sweep_excess_income"],
  },
  {
    id: "paystub",
    label: "Paystub & recurring",
    description: "Layer paystub detail or propose scheduled rows.",
    kinds: ["apply_paystub_template", "propose_recurring_schedule"],
  },
  {
    id: "housekeeping",
    label: "Housekeeping",
    description: "Retention cleanup + summary reports.",
    kinds: [
      "archive_completed_goals", "cleanup_old_notifications",
      "monthly_summary_notification",
    ],
  },
];

// Lower priority runs FIRST in the Recommended-order sort. The idea:
//   - Detection / classification runs before mutation
//   - Content enrichment before content creation
//   - Alerts fire after the row's state has settled
//   - Money movement (goals / budgets) is late — depends on final amount
//   - Housekeeping is last (retention / summaries)
// Any kind not listed defaults to 500 (middle of the pack).
const ACTION_PRIORITY = {
  flag_duplicate:               10,
  mark_as_transfer:             20,
  set_category:                 30,
  apply_paystub_template:       40,
  add_note:                     50,
  split_txn:                    60,
  notify_unusually_large_txn:  100,
  notify_low_balance:          110,
  notify_cc_utilization:       120,
  notify_scheduled_miss:       130,
  burn_rate_alarm:             140,
  contribute_to_goal_pct:      200,
  sweep_to_goal:               210,
  round_up_to_goal:            220,
  sweep_excess_income:         230,
  rollover_unused_budget:      300,
  seasonal_bump:               310,
  move_budget_slack:           320,
  propose_recurring_schedule:  400,
  monthly_summary_notification:800,
  archive_completed_goals:     900,
  cleanup_old_notifications:   910,
};

// Trigger sort order for Recommended-order. Rules with the same trigger
// stay together (their internal order matters); triggers are laid out
// most-frequent → least-frequent so hot-path rules run first when the
// user scans the list.
const TRIGGER_PRIORITY = {
  transaction_arrived: 10,
  income_landed:       20,
  balance_changed:     30,
  daily_check:         40,
  period_rolled_over:  50,
};

// ─── Action add menu ─────────────────────────────────────────────────────────
// Cascading menu:
//   [category list] → hover/click → [actions in that category]
// The whole thing is portaled to document.body with fixed positioning so
// the sheet's scroll container doesn't clip it (same trick the native
// <select> in Add Transaction uses). Only categories with at least one
// available action are rendered.
function ActionAddMenu({ available, onPick, theme, darkMode }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null); // { top, left } in viewport coords
  const [activeCat, setActiveCat] = useState(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  // Only categories with at least one server-recognized action show up.
  // If a stage's actions haven't rolled out to the connected backend
  // yet, that category is silently omitted.
  const availableSet = useMemo(() => new Set(available || []), [available]);
  const visibleCategories = useMemo(() =>
    ACTION_CATEGORIES
      .map(cat => ({ ...cat, kinds: cat.kinds.filter(k => availableSet.has(k)) }))
      .filter(cat => cat.kinds.length > 0),
    [availableSet]
  );

  // Left-anchor so the submenu extends RIGHTWARD (classic cascading
  // pattern). If the whole thing would overflow the viewport we clamp
  // to a small right margin — desktop viewports have ample room past
  // the sheet, so overflow is rare in practice.
  useEffect(() => {
    if (!open || !btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    // Assume main list ~208px + submenu ~272px + gap = ~480px total.
    const APPROX_MENU_WIDTH = 500;
    const left = Math.min(
      rect.left,
      Math.max(8, window.innerWidth - APPROX_MENU_WIDTH - 8)
    );
    setPos({ top: rect.bottom + 4, left });
    setActiveCat(prev => prev || visibleCategories[0]?.id || null);
  }, [open, visibleCategories]);

  // Click-outside: close when clicking anywhere that isn't the button
  // OR the portaled menu. Both refs must be checked because the menu
  // lives at document.body (outside the sheet's DOM subtree).
  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      const inBtn  = btnRef.current  && btnRef.current.contains(e.target);
      const inMenu = menuRef.current && menuRef.current.contains(e.target);
      if (!inBtn && !inMenu) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  if (!available?.length) {
    return (
      <span className={`text-[11px] ${theme.textSubtle}`}>
        No actions available yet
      </span>
    );
  }

  const activeCategory =
    visibleCategories.find(c => c.id === activeCat) || visibleCategories[0];

  return (
    <>
      <button ref={btnRef} type="button" onClick={() => setOpen(o => !o)}
        className="text-[11px] font-semibold text-violet-500 flex items-center gap-1">
        <Plus className="w-3 h-3" /> Add action
      </button>
      {open && pos && createPortal(
        <div ref={menuRef}
          style={{
            position: "fixed",
            top: pos.top,
            left: pos.left,
            zIndex: 90,
          }}
          className="flex items-start">
          {/* Categories column — main list */}
          <div className={`w-52 ${theme.surface} border ${theme.border} rounded-l-xl shadow-xl`}
            style={{ maxHeight: "min(24rem, 55vh)", overflowY: "auto" }}>
            {visibleCategories.map(cat => {
              const isActive = cat.id === activeCategory?.id;
              return (
                <button key={cat.id} type="button"
                  onMouseEnter={() => setActiveCat(cat.id)}
                  onClick={() => setActiveCat(cat.id)}
                  className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 transition-colors ${
                    isActive
                      ? (darkMode ? "bg-slate-800 text-violet-400" : "bg-slate-100 text-violet-600")
                      : theme.hover
                  }`}>
                  <div className="min-w-0">
                    <div className="font-semibold">{cat.label}</div>
                    <div className={`text-[10px] ${theme.textSubtle} truncate`}>
                      {cat.kinds.length} action{cat.kinds.length !== 1 ? "s" : ""}
                    </div>
                  </div>
                  <ChevronRight className={`w-3.5 h-3.5 flex-shrink-0 ${isActive ? "text-violet-500" : "opacity-40"}`} />
                </button>
              );
            })}
          </div>
          {/* Actions column — child submenu for the active category */}
          {activeCategory && (
            <div className={`w-64 ${theme.surface} border-t border-r border-b ${theme.border} rounded-r-xl shadow-xl -ml-px`}
              style={{ maxHeight: "min(24rem, 55vh)", overflowY: "auto" }}>
              {activeCategory.kinds.map(k => {
                const meta = ACTION_META[k] || { label: k };
                return (
                  <button key={k} type="button"
                    onClick={() => { onPick(k); setOpen(false); }}
                    className={`w-full text-left px-3 py-2 ${theme.hover} text-xs`}>
                    <div className="font-semibold">{meta.label}</div>
                    {meta.description && (
                      <div className={`text-[10px] ${theme.textSubtle}`}>{meta.description}</div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>,
        document.body
      )}
    </>
  );
}

// ─── Action params editor ────────────────────────────────────────────────────
// Per-action UI. Each case renders whatever inputs that action's params
// need. Unknown kinds render a raw JSON textarea as a safety net so a
// future stage's action still works if the deploy is ahead of the client.
function ActionParamsEditor({ kind, params, onPatch, catList = [], accounts = [], budgets = [], goals = [], currentTrigger, theme, darkMode }) {
  const inputCls = `w-full px-2.5 py-1.5 ${theme.inputBg} border ${theme.border} rounded-lg text-xs focus:outline-none focus:border-violet-500`;

  // Trigger-mismatch hint — nudge the user if their rule's trigger
  // doesn't match this action's preferredTrigger. Doesn't block the
  // save; some setups are legitimate (e.g. running low-balance check on
  // balance_changed instead of daily_check).
  const preferred = ACTION_META[kind]?.preferredTrigger;
  const mismatch = preferred && currentTrigger && preferred !== currentTrigger;
  const MismatchHint = mismatch ? (
    <div className={`text-[10px] mt-1.5 flex items-start gap-1 ${darkMode ? "text-amber-400" : "text-amber-600"}`}>
      <AlertCircle className="w-3 h-3 flex-shrink-0 mt-0.5" />
      <span>
        This action is designed for <b>{preferred.replace(/_/g, " ")}</b> triggers.
        It may not fire meaningfully on the current one.
      </span>
    </div>
  ) : null;

  if (kind === "mark_as_transfer") {
    return <p className={`text-[11px] ${theme.textSubtle}`}>No settings needed.</p>;
  }

  if (kind === "add_note") {
    return (
      <div className="space-y-1.5">
        <input value={params.note || ""}
          onChange={e => onPatch({ note: e.target.value })}
          placeholder="Note text to attach to matching transactions"
          className={inputCls} />
        <div className={`flex items-center gap-2 text-[11px] ${theme.textSubtle}`}>
          <label className="flex items-center gap-1 cursor-pointer">
            <input type="radio" name={`note-mode-${kind}`}
              checked={params.mode !== "append"}
              onChange={() => onPatch({ mode: "overwrite" })} />
            Overwrite
          </label>
          <label className="flex items-center gap-1 cursor-pointer">
            <input type="radio" name={`note-mode-${kind}`}
              checked={params.mode === "append"}
              onChange={() => onPatch({ mode: "append" })} />
            Append
          </label>
        </div>
      </div>
    );
  }

  if (kind === "set_category") {
    return (
      <select value={params.category || ""}
        onChange={e => onPatch({ category: e.target.value })}
        className={inputCls}>
        <option value="">— Pick a category —</option>
        {catList.map(c => <option key={c} value={c}>{c}</option>)}
      </select>
    );
  }

  if (kind === "flag_duplicate") {
    return (
      <div className="flex items-center gap-2">
        <span className={`text-[11px] ${theme.textSubtle}`}>Match within</span>
        <input type="number" min="0" max="7"
          value={params.withinDays ?? 0}
          onChange={e => onPatch({ withinDays: Math.max(0, Math.min(7, Number(e.target.value) || 0)) })}
          className={`w-14 ${inputCls}`} />
        <span className={`text-[11px] ${theme.textSubtle}`}>day(s) of this transaction</span>
      </div>
    );
  }

  if (kind === "split_txn") {
    const splits = Array.isArray(params.splits) ? params.splits : [];
    const patchSplit = (i, patch) =>
      onPatch({ splits: splits.map((s, idx) => idx === i ? { ...s, ...patch } : s) });
    const addSplit = () =>
      onPatch({ splits: [...splits, { category: "", amount: "", note: "" }] });
    const removeSplit = (i) =>
      onPatch({ splits: splits.filter((_, idx) => idx !== i) });
    return (
      <div className="space-y-1.5">
        {splits.map((s, i) => (
          <div key={i} className="grid grid-cols-[1fr_80px_1fr_28px] gap-1.5 items-center">
            <select value={s.category || ""}
              onChange={e => patchSplit(i, { category: e.target.value })}
              className={inputCls}>
              <option value="">— Category —</option>
              {catList.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <input type="number" step="0.01" min="0"
              value={s.amount}
              onChange={e => patchSplit(i, { amount: e.target.value })}
              placeholder="0.00"
              className={`${inputCls} text-right`} />
            <input value={s.note || ""}
              onChange={e => patchSplit(i, { note: e.target.value })}
              placeholder="Split note (optional)"
              className={inputCls} />
            <button type="button" onClick={() => removeSplit(i)}
              className={`p-1 rounded-md ${theme.textSubtle} hover:text-rose-500`}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
        <button type="button" onClick={addSplit}
          className="text-[11px] font-semibold text-violet-500 flex items-center gap-1">
          <Plus className="w-3 h-3" /> Add split
        </button>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Sum of splits must be ≤ the transaction's amount. Rules are idempotent —
          re-firing on a re-synced row won't double-split.
        </p>
      </div>
    );
  }

  if (kind === "notify_low_balance") {
    const cashAccounts = accounts.filter(a => a.type !== "credit");
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Account</label>
            <select value={params.accountId || ""}
              onChange={e => onPatch({ accountId: e.target.value })}
              className={inputCls}>
              <option value="">All non-credit accounts</option>
              {cashAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Threshold ($)</label>
            <input type="number" step="0.01" min="0"
              value={params.threshold ?? ""}
              onChange={e => onPatch({ threshold: e.target.value })}
              placeholder="100.00" className={`${inputCls} text-right`} />
          </div>
        </div>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "notify_cc_utilization") {
    const cards = accounts.filter(a => a.type === "credit");
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Card</label>
            <select value={params.accountId || ""}
              onChange={e => onPatch({ accountId: e.target.value })}
              className={inputCls}>
              <option value="">All credit cards</option>
              {cards.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Threshold (%)</label>
            <input type="number" step="1" min="1" max="100"
              value={params.thresholdPct ?? 30}
              onChange={e => onPatch({ thresholdPct: Math.max(1, Math.min(100, Number(e.target.value) || 30)) })}
              className={`${inputCls} text-right`} />
          </div>
        </div>
        {cards.length === 0 && (
          <p className={`text-[10px] ${theme.textSubtle}`}>
            No credit accounts connected yet — this rule will do nothing.
          </p>
        )}
        {MismatchHint}
      </div>
    );
  }

  if (kind === "notify_scheduled_miss") {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <span className={`text-[11px] ${theme.textSubtle}`}>Grace period</span>
          <input type="number" min="0" max="30"
            value={params.graceDays ?? 2}
            onChange={e => onPatch({ graceDays: Math.max(0, Math.min(30, Number(e.target.value) || 0)) })}
            className={`w-14 ${inputCls}`} />
          <span className={`text-[11px] ${theme.textSubtle}`}>days after expected date</span>
        </div>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "notify_unusually_large_txn") {
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Multiplier vs median</label>
            <input type="number" step="0.1" min="1.5" max="20"
              value={params.multiplier ?? 3}
              onChange={e => onPatch({ multiplier: Math.max(1.5, Math.min(20, Number(e.target.value) || 3)) })}
              className={`${inputCls} text-right`} />
          </div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Lookback (days)</label>
            <input type="number" step="1" min="7" max="365"
              value={params.lookbackDays ?? 90}
              onChange={e => onPatch({ lookbackDays: Math.max(7, Math.min(365, Number(e.target.value) || 90)) })}
              className={`${inputCls} text-right`} />
          </div>
        </div>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Needs at least 3 prior transactions at the same merchant to run — the median is meaningless below that.
        </p>
        {MismatchHint}
      </div>
    );
  }

  // Shared: a budget picker. Excludes card-usage budgets (accountId
  // set) since those aren't category budgets and rollover doesn't
  // apply the same way. "All budgets" is offered only where the
  // action supports scope=all (rollover_unused_budget, burn_rate_alarm).
  const budgetOptions = budgets.filter(b => !b.accountId);
  const budgetLabel = (b) => b.category;

  if (kind === "rollover_unused_budget") {
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Budget</label>
            <select value={params.budgetId || ""}
              onChange={e => onPatch({ budgetId: e.target.value })}
              className={inputCls}>
              <option value="">All category budgets</option>
              {budgetOptions.map(b =>
                <option key={b.id} value={b.id}>{budgetLabel(b)}</option>
              )}
            </select>
          </div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Max rollover ($, optional)</label>
            <input type="number" step="0.01" min="0"
              value={params.maxRollover ?? ""}
              onChange={e => onPatch({ maxRollover: e.target.value })}
              placeholder="No cap" className={`${inputCls} text-right`} />
          </div>
        </div>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Fires at the end of every master period. Unused amount carries
          into the next period (up to Max, if set). Sets rollover credit
          each time — leftover shrinks naturally when the credit is spent.
        </p>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "seasonal_bump") {
    const MONTHS = [
      "January","February","March","April","May","June",
      "July","August","September","October","November","December",
    ];
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-3 gap-1.5">
          <div className="col-span-2">
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Budget</label>
            <select value={params.budgetId || ""}
              onChange={e => onPatch({ budgetId: e.target.value })}
              className={inputCls}>
              <option value="">— Pick a budget —</option>
              {budgetOptions.map(b =>
                <option key={b.id} value={b.id}>{budgetLabel(b)}</option>
              )}
            </select>
          </div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Month</label>
            <select value={params.monthNumber ?? 12}
              onChange={e => onPatch({ monthNumber: Number(e.target.value) })}
              className={inputCls}>
              {MONTHS.map((m, i) =>
                <option key={i} value={i + 1}>{m}</option>
              )}
            </select>
          </div>
        </div>
        <div>
          <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Bump amount ($)</label>
          <input type="number" step="0.01" min="0"
            value={params.bumpAmount ?? ""}
            onChange={e => onPatch({ bumpAmount: e.target.value })}
            placeholder="0.00"
            className={`${inputCls} text-right`} />
        </div>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Fires at every period boundary but only applies when the new
          period starts in the selected month. Adds to whatever rollover
          credit is already there.
        </p>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "burn_rate_alarm") {
    return (
      <div className="space-y-1.5">
        <div>
          <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Budget</label>
          <select value={params.budgetId || ""}
            onChange={e => onPatch({ budgetId: e.target.value })}
            className={inputCls}>
            <option value="">All category budgets</option>
            {budgetOptions.map(b =>
              <option key={b.id} value={b.id}>{budgetLabel(b)}</option>
            )}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Warn at spent %</label>
            <input type="number" step="1" min="1" max="100"
              value={params.warnPct ?? 80}
              onChange={e => onPatch({ warnPct: Math.max(1, Math.min(100, Number(e.target.value) || 80)) })}
              className={`${inputCls} text-right`} />
          </div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Only after elapsed %</label>
            <input type="number" step="1" min="1" max="100"
              value={params.timeElapsedThresholdPct ?? 50}
              onChange={e => onPatch({ timeElapsedThresholdPct: Math.max(1, Math.min(100, Number(e.target.value) || 50)) })}
              className={`${inputCls} text-right`} />
          </div>
        </div>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Only fires when BOTH thresholds are crossed — e.g. 80% spent
          with only 50% of the period elapsed. Prevents nagging on a
          budget that legitimately runs out at the end.
        </p>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "move_budget_slack") {
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>From (source)</label>
            <select value={params.sourceBudgetId || ""}
              onChange={e => onPatch({ sourceBudgetId: e.target.value })}
              className={inputCls}>
              <option value="">— Source budget —</option>
              {budgetOptions.map(b =>
                <option key={b.id} value={b.id}>{budgetLabel(b)}</option>
              )}
            </select>
          </div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>To (target)</label>
            <select value={params.targetBudgetId || ""}
              onChange={e => onPatch({ targetBudgetId: e.target.value })}
              className={inputCls}>
              <option value="">— Target budget —</option>
              {budgetOptions.map(b =>
                <option key={b.id} value={b.id}>{budgetLabel(b)}</option>
              )}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Amount to move ($)</label>
            <input type="number" step="0.01" min="0"
              value={params.amount ?? 50}
              onChange={e => onPatch({ amount: e.target.value })}
              className={`${inputCls} text-right`} />
          </div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Source under %</label>
            <input type="number" step="1" min="1" max="100"
              value={params.sourceMaxUsedPct ?? 40}
              onChange={e => onPatch({ sourceMaxUsedPct: Math.max(1, Math.min(100, Number(e.target.value) || 40)) })}
              className={`${inputCls} text-right`} />
          </div>
        </div>
        <label className="flex items-center gap-1.5 text-[11px]">
          <input type="checkbox"
            checked={params.requireTargetOver !== false}
            onChange={e => onPatch({ requireTargetOver: e.target.checked })} />
          <span className={theme.textSubtle}>Only move when target is already over cap</span>
        </label>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Runs at most once per period per rule. Clamps to whatever slack the
          source actually has — never puts source below zero.
        </p>
        {MismatchHint}
      </div>
    );
  }

  // Shared goal picker — filters out account-linked goals because the
  // backend actions can't safely write to them (their `saved` is
  // derived from account balance). The dropdown surfaces this so the
  // user isn't puzzled by their linked goals being missing.
  const manualGoals = goals.filter(g => !g.accountId);
  const goalPicker = (
    <>
      <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Goal</label>
      <select value={params.goalId || ""}
        onChange={e => onPatch({ goalId: e.target.value })}
        className={inputCls}>
        <option value="">— Pick a goal —</option>
        {manualGoals.map(g =>
          <option key={g.id} value={g.id}>{g.name}</option>
        )}
      </select>
      {manualGoals.length === 0 && (
        <p className={`text-[10px] ${theme.textSubtle} mt-1`}>
          No unlinked goals available. Create a goal without linking it to an
          account (link-linked goals derive from balance and can't accept
          automation contributions).
        </p>
      )}
    </>
  );

  if (kind === "contribute_to_goal_pct") {
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-[1fr_100px] gap-1.5">
          <div>{goalPicker}</div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>% of income</label>
            <input type="number" step="0.1" min="0.1" max="100"
              value={params.pct ?? 10}
              onChange={e => onPatch({ pct: Math.max(0.1, Math.min(100, Number(e.target.value) || 10)) })}
              className={`${inputCls} text-right`} />
          </div>
        </div>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Fires on every income transaction. Multiple % rules stack — order
          them if you want a specific priority.
        </p>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "sweep_to_goal") {
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-[1fr_100px] gap-1.5">
          <div>{goalPicker}</div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Sweep $</label>
            <input type="number" step="0.01" min="0.01"
              value={params.amount ?? 100}
              onChange={e => onPatch({ amount: e.target.value })}
              className={`${inputCls} text-right`} />
          </div>
        </div>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Skipped if the incoming income is smaller than the sweep amount
          (prevents dipping a small paycheck negative).
        </p>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "round_up_to_goal") {
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-[1fr_100px] gap-1.5">
          <div>{goalPicker}</div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Round to $</label>
            <input type="number" step="0.25" min="0.25" max="100"
              value={params.roundTo ?? 1}
              onChange={e => onPatch({ roundTo: Math.max(0.25, Math.min(100, Number(e.target.value) || 1)) })}
              className={`${inputCls} text-right`} />
          </div>
        </div>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Every expense on a non-credit account rounds up to the nearest ${" "}
          {params.roundTo || 1}; the change goes to the goal. Transfers and
          credit-card swipes are skipped.
        </p>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "sweep_excess_income") {
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-[1fr_120px] gap-1.5">
          <div>{goalPicker}</div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Cap $ (optional)</label>
            <input type="number" step="0.01" min="0"
              value={params.maxSweep ?? ""}
              onChange={e => onPatch({ maxSweep: e.target.value })}
              placeholder="No cap"
              className={`${inputCls} text-right`} />
          </div>
        </div>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Fires at each period boundary. Excess = income received last period
          − sum of category budget caps (including any rollover credit).
          Only positive excess is swept.
        </p>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "archive_completed_goals" || kind === "cleanup_old_notifications") {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <span className={`text-[11px] ${theme.textSubtle}`}>Older than</span>
          <input type="number" min="1" max="365"
            value={params.afterDays ?? 30}
            onChange={e => onPatch({ afterDays: Math.max(1, Math.min(365, Number(e.target.value) || 30)) })}
            className={`w-16 ${inputCls} text-right`} />
          <span className={`text-[11px] ${theme.textSubtle}`}>days</span>
        </div>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "monthly_summary_notification" || kind === "apply_paystub_template") {
    return (
      <div className="space-y-1.5">
        <p className={`text-[11px] ${theme.textSubtle}`}>No settings needed.</p>
        {MismatchHint}
      </div>
    );
  }

  if (kind === "propose_recurring_schedule") {
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Occurrences to see first</label>
            <input type="number" min="2" max="10"
              value={params.N ?? 3}
              onChange={e => onPatch({ N: Math.max(2, Math.min(10, Number(e.target.value) || 3)) })}
              className={`${inputCls} text-right`} />
          </div>
          <div>
            <label className={`text-[10px] ${theme.textSubtle} block mb-1`}>Amount tolerance $</label>
            <input type="number" min="0" max="100" step="0.01"
              value={params.tolerance ?? 5}
              onChange={e => onPatch({ tolerance: Math.max(0, Math.min(100, Number(e.target.value) || 5)) })}
              className={`${inputCls} text-right`} />
          </div>
        </div>
        <p className={`text-[10px] ${theme.textSubtle}`}>
          Only proposes once per (merchant, account) pair. If you already have
          a scheduled row for that pair, or you dismissed a previous
          suggestion, this rule stays silent.
        </p>
        {MismatchHint}
      </div>
    );
  }

  // Unknown kind — raw JSON escape hatch.
  return (
    <textarea
      value={JSON.stringify(params, null, 2)}
      onChange={e => {
        try { onPatch(JSON.parse(e.target.value) || {}); }
        catch { /* invalid JSON while typing — ignore */ }
      }}
      rows={4}
      className={inputCls}
    />
  );
}

// ─── Automations Panel ───────────────────────────────────────────────────────
// Per-user rule engine. Two subpages:
//   Rules  → list of automations (drag reorder, enable toggle, edit, delete)
//   History → private log of what fired (30-day retention; errors sticky
//             until acknowledged)
// Editing (create / update / delete rules) is DESKTOP-ONLY per user spec —
// mobile shows a hint but can still toggle rules on/off and view history.
// Actions vocabulary is empty in the foundation stage; the rule builder's
// Actions picker shows a helpful "will fill in over the next stages" note
// instead of an empty dropdown so nothing looks broken.
const TRIGGER_LABELS = {
  transaction_arrived: "When a transaction lands",
  income_landed:       "When income lands (positive amount)",
  period_rolled_over:  "When a budget period rolls over",
  daily_check:         "Once a day (8 AM)",
  balance_changed:     "When an account balance changes",
};
const OP_LABELS = {
  eq: "equals", neq: "does not equal",
  contains: "contains",
  gt: ">", gte: "≥", lt: "<", lte: "≤",
  in: "is one of",
};
const FIELD_LABELS = {
  merchant: "Merchant", category: "Category",
  amount: "Amount (signed)", absAmount: "Amount (absolute)",
  accountId: "Account", accountType: "Account type",
  pending: "Pending", isTransfer: "Is transfer",
  weekday: "Weekday (0=Sun)",
};

function AutomationsPanel({ theme, darkMode, toast }) {
  const { budgets, categories, accounts, goals } = useData();
  const [subpage, setSubpage] = useState("rules");
  const [rules, setRules] = useState([]);
  const [history, setHistory] = useState([]);
  const [vocab, setVocab] = useState(null);
  const [editing, setEditing] = useState(null);  // rule object or "new" sentinel
  const [confirmDel, setConfirmDel] = useState(null);
  const [desktop, setDesktop] = useState(true);

  // Category picker vocabulary — same fold used elsewhere: real
  // categories table first, custom budget categories folded in,
  // built-in fallback last. Passed through to the action builder so
  // set_category and split_txn dropdowns show every category the
  // user could pick anywhere else in the app.
  const catList = (() => {
    const seen = new Set(), out = [];
    const push = (n) => {
      const t = String(n || "").trim();
      if (!t || seen.has(t.toLowerCase())) return;
      seen.add(t.toLowerCase()); out.push(t);
    };
    if (categories?.length) for (const c of categories) push(c.name);
    else for (const c of Object.keys(CAT_COLORS)) push(c);
    for (const b of budgets || []) { if (!b.accountId) push(b.category); }
    return out;
  })();

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const set = () => setDesktop(mq.matches);
    set(); mq.addEventListener?.("change", set);
    return () => mq.removeEventListener?.("change", set);
  }, []);

  const load = useCallback(async () => {
    try {
      const [r, h, v] = await Promise.all([
        api.listAutomations(),
        api.getAutomationHistory(),
        api.getAutomationVocab(),
      ]);
      setRules(r); setHistory(h); setVocab(v);
    } catch { /* non-fatal */ }
  }, []);
  useEffect(() => { load(); }, [load]);

  const unresolvedErrors = history.filter(h => h.status === "error" && !h.acknowledged).length;

  const saveRule = async (rule) => {
    try {
      if (rule.id) {
        await api.updateAutomation(rule.id, rule);
        toast?.("Rule updated", "success");
      } else {
        await api.createAutomation(rule);
        toast?.("Rule created", "success");
      }
      setEditing(null);
      load();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    }
  };

  const toggleEnabled = async (r) => {
    try {
      await api.updateAutomation(r.id, { enabled: !r.enabled });
      setRules(rows => rows.map(x => x.id === r.id ? { ...x, enabled: !r.enabled } : x));
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const performDel = async () => {
    if (!confirmDel) return;
    try {
      await api.deleteAutomation(confirmDel.id);
      toast?.("Rule deleted", "success");
      setConfirmDel(null);
      load();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const ackAll = async () => {
    try {
      await api.acknowledgeAllAutomationErrors();
      toast?.("All errors acknowledged", "success");
      load();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  // Sort rules by:
  //   1. TRIGGER_PRIORITY (transaction_arrived first, period_rolled_over last)
  //   2. Priority of the rule's FIRST action (detection → mutation → alerts
  //      → money movement → housekeeping) — see ACTION_PRIORITY
  //   3. Rule name alphabetical for stable tie-breaking
  // Rules with no actions fall to the bottom of their trigger group so
  // the user notices and either adds actions or deletes them.
  const applyRecommendedOrder = async () => {
    const sorted = [...rules].sort((a, b) => {
      const trigA = TRIGGER_PRIORITY[a.triggerType] ?? 999;
      const trigB = TRIGGER_PRIORITY[b.triggerType] ?? 999;
      if (trigA !== trigB) return trigA - trigB;
      const actA = a.actions?.[0]?.kind
        ? (ACTION_PRIORITY[a.actions[0].kind] ?? 500)
        : 999;
      const actB = b.actions?.[0]?.kind
        ? (ACTION_PRIORITY[b.actions[0].kind] ?? 500)
        : 999;
      if (actA !== actB) return actA - actB;
      return String(a.name).localeCompare(String(b.name));
    });
    // Bail if nothing would change — user hits the button, gets a toast,
    // moves on. No API call.
    const same = sorted.every((r, i) => r.id === rules[i].id);
    if (same) {
      toast?.("Rules are already in the recommended order", "success");
      return;
    }
    try {
      await api.reorderAutomations(sorted.map(r => r.id));
      toast?.("Rules re-sorted by recommended order", "success");
      load();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  return (
    <div className="space-y-4">
      {/* Subpage pill */}
      <div className={`flex p-1 rounded-xl ${darkMode ? "bg-slate-800" : "bg-slate-100"} w-fit`}>
        {[
          { id: "rules",   label: "Rules" },
          { id: "history", label: `History${unresolvedErrors ? ` · ${unresolvedErrors}!` : ""}` },
        ].map(o => (
          <button key={o.id}
            onClick={() => setSubpage(o.id)}
            className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition ${
              subpage === o.id
                ? (darkMode ? "bg-slate-900 shadow text-violet-400" : "bg-white shadow text-violet-600")
                : theme.textMuted
            }`}>
            {o.label}
          </button>
        ))}
      </div>

      {subpage === "rules" ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className={`text-sm ${theme.textSubtle}`}>
              {rules.length} rule{rules.length !== 1 ? "s" : ""}
              {!desktop && rules.length === 0 && (
                <span className="ml-1">· open Coinvane on desktop to author rules</span>
              )}
            </p>
            {desktop && (
              <div className="flex items-center gap-2">
                {rules.length > 1 && (
                  <button type="button"
                    onClick={applyRecommendedOrder}
                    title="Sort rules by recommended execution order (detection → mutation → alerts → money movement → housekeeping)"
                    className={`text-xs font-semibold px-3 py-2 rounded-xl border ${theme.border} ${theme.surface} ${theme.hover} flex items-center gap-1.5`}>
                    <Sparkles className="w-3.5 h-3.5" />
                    Recommended order
                  </button>
                )}
                <motion.button whileTap={{ scale: 0.95 }}
                  onClick={() => setEditing("new")}
                  className="bg-violet-500 hover:bg-violet-600 text-white px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-1.5 shadow-sm shadow-violet-500/30">
                  <Plus className="w-4 h-4" /> New Rule
                </motion.button>
              </div>
            )}
          </div>
          {rules.length === 0 ? (
            <div className={`${theme.surface} border-2 border-dashed ${darkMode ? "border-slate-700" : "border-slate-300"} rounded-2xl p-10 text-center`}>
              <Sparkles className={`w-10 h-10 ${theme.textSubtle} mx-auto mb-3`} />
              <p className={`${theme.textMuted} mb-1 text-sm`}>No automations yet.</p>
              <p className={`${theme.textSubtle} text-xs max-w-sm mx-auto`}>
                Set rules to auto-tag transfers, sweep round-ups into goals,
                roll over unused budget, alert on low balance, and more.
              </p>
            </div>
          ) : (
            <div className={`${theme.surface} rounded-2xl border ${theme.border} divide-y ${theme.divide}`}>
              {rules.map(r => (
                <div key={r.id} className="flex items-center gap-3 px-4 py-3">
                  <button onClick={() => toggleEnabled(r)}
                    title={r.enabled ? "Disable rule" : "Enable rule"}
                    className={`w-9 h-5 rounded-full flex items-center transition-colors flex-shrink-0 ${
                      r.enabled ? "bg-violet-500 justify-end" : (darkMode ? "bg-slate-700 justify-start" : "bg-slate-300 justify-start")
                    }`}>
                    <span className="w-4 h-4 rounded-full bg-white mx-0.5" />
                  </button>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-sm truncate">{r.name}</div>
                    <div className={`text-xs ${theme.textSubtle} truncate`}>
                      {TRIGGER_LABELS[r.triggerType] || r.triggerType}
                      {r.conditions?.length > 0 && ` · ${r.conditions.length} condition${r.conditions.length !== 1 ? "s" : ""}`}
                      {r.actions?.length > 0 && ` · ${r.actions.length} action${r.actions.length !== 1 ? "s" : ""}`}
                    </div>
                  </div>
                  {desktop && (
                    <>
                      <button onClick={() => setEditing(r)}
                        title="Edit rule"
                        className={`p-1.5 rounded-lg ${theme.hover} ${theme.textSubtle}`}>
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button onClick={() => setConfirmDel(r)}
                        title="Delete rule"
                        className={`p-1.5 rounded-lg ${theme.hover} text-rose-500`}>
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className={`text-sm ${theme.textSubtle}`}>
              Last {history.length} {history.length === 1 ? "fire" : "fires"} · 30-day retention
            </p>
            {unresolvedErrors > 0 && (
              <button onClick={ackAll}
                className={`text-xs font-semibold px-3 py-1.5 rounded-lg border ${theme.border} ${theme.surface} text-rose-500 hover:bg-rose-500/10`}>
                Acknowledge {unresolvedErrors} error{unresolvedErrors !== 1 ? "s" : ""}
              </button>
            )}
          </div>
          {history.length === 0 ? (
            <div className={`${theme.surface} rounded-2xl border ${theme.border} px-5 py-12 text-center text-sm ${theme.textSubtle}`}>
              No automations have fired yet.
            </div>
          ) : (
            <div className={`${theme.surface} rounded-2xl border ${theme.border} divide-y ${theme.divide}`}>
              {history.map(h => {
                const isErr = h.status === "error";
                const statusColor = h.status === "success"
                  ? "text-emerald-500"
                  : isErr ? "text-rose-500" : theme.textSubtle;
                const isUnack = isErr && !h.acknowledged;
                return (
                  <div key={h.id} className={`flex items-start gap-3 px-4 py-2.5 ${isUnack ? (darkMode ? "bg-rose-500/5" : "bg-rose-50/40") : ""}`}>
                    <div className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${
                      h.status === "success" ? "bg-emerald-500" : isErr ? "bg-rose-500" : "bg-slate-400"
                    }`} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-sm">{h.ruleName || "(deleted rule)"}</span>
                        <span className={`text-[10px] font-semibold uppercase tracking-wider ${statusColor}`}>
                          {h.status}
                        </span>
                      </div>
                      <div className={`text-xs ${theme.textSubtle}`}>{h.summary || "—"}</div>
                      {h.errorMessage && (
                        <div className="text-xs text-rose-500 mt-0.5 break-words">{h.errorMessage}</div>
                      )}
                      <div className={`text-[10px] ${theme.textSubtle} mt-0.5`}>
                        {new Date(h.firedAt).toLocaleString()}
                      </div>
                    </div>
                    {isUnack && (
                      <button
                        onClick={async () => {
                          try {
                            await api.acknowledgeAutomationHistory(h.id);
                            load();
                          } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
                        }}
                        className={`text-[11px] font-semibold px-2.5 py-1 rounded-md border ${theme.border} ${theme.hover} flex-shrink-0`}>
                        Acknowledge
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <RuleBuilderSheet
        open={!!editing}
        onClose={() => setEditing(null)}
        rule={editing === "new" ? null : editing}
        vocab={vocab}
        catList={catList}
        accounts={accounts}
        budgets={budgets}
        goals={goals}
        theme={theme} darkMode={darkMode}
        onSave={saveRule}
      />
      <ConfirmDialog
        open={!!confirmDel}
        onCancel={() => setConfirmDel(null)}
        onConfirm={performDel}
        theme={theme} darkMode={darkMode}
        title="Delete this rule?"
        message={confirmDel ? `"${confirmDel.name}" will stop firing immediately. History entries stay.` : ""}
      />
    </div>
  );
}

// Action metadata — the frontend owns per-action label + param schema so
// server /vocab just publishes the list of KINDS. New stages add entries
// here alongside the backend action handler. Keep alphabetized by kind
// so the picker order stays stable.
// Per-action metadata. `preferredTrigger` is a hint for the UI — when a
// user picks an action, we nudge them if their current trigger doesn't
// match what the action is designed for (e.g. daily-only actions on a
// transaction_arrived trigger will never fire meaningfully).
const ACTION_META = {
  add_note: {
    label: "Add note",
    description: "Attach a note to matching transactions.",
    defaults: () => ({ note: "", mode: "overwrite" }),
    preferredTrigger: "transaction_arrived",
  },
  apply_paystub_template: {
    label: "Apply paystub template",
    description: "Copy the most recent paystub blob from this merchant, scaling amounts to the new net.",
    defaults: () => ({}),
    preferredTrigger: "income_landed",
  },
  archive_completed_goals: {
    label: "Archive completed goals",
    description: "Hide goals from the main list once they've been at 100% for a while.",
    defaults: () => ({ afterDays: 30 }),
    preferredTrigger: "daily_check",
  },
  burn_rate_alarm: {
    label: "Alert on budget burn rate",
    description: "Notify when a budget is being spent faster than the period is elapsing.",
    defaults: () => ({ budgetId: "", warnPct: 80, timeElapsedThresholdPct: 50 }),
    preferredTrigger: "daily_check",
  },
  cleanup_old_notifications: {
    label: "Clean up old notifications",
    description: "Delete READ notifications older than N days (never touches unread ones).",
    defaults: () => ({ afterDays: 30 }),
    preferredTrigger: "daily_check",
  },
  contribute_to_goal_pct: {
    label: "Contribute % of income to a goal",
    description: "Push a percentage of every incoming paycheck into a savings goal.",
    defaults: () => ({ goalId: "", pct: 10 }),
    preferredTrigger: "income_landed",
  },
  flag_duplicate: {
    label: "Flag possible duplicate",
    description: "Drop an in-app notification if another same-amount txn is nearby in time.",
    defaults: () => ({ withinDays: 0 }),
    preferredTrigger: "transaction_arrived",
  },
  mark_as_transfer: {
    label: "Mark as transfer",
    description: "Flag the row so it's excluded from income + budget totals.",
    defaults: () => ({}),
    preferredTrigger: "transaction_arrived",
  },
  monthly_summary_notification: {
    label: "Monthly summary notification",
    description: "At period boundaries that cross a calendar month, drop a summary of income / spent / delta.",
    defaults: () => ({}),
    preferredTrigger: "period_rolled_over",
  },
  move_budget_slack: {
    label: "Move budget slack",
    description: "Shift unused budget from one category into another that's over.",
    defaults: () => ({
      sourceBudgetId: "", targetBudgetId: "",
      amount: 50, sourceMaxUsedPct: 40, requireTargetOver: true,
    }),
    preferredTrigger: "daily_check",
  },
  notify_cc_utilization: {
    label: "Alert on credit-card utilization",
    description: "Notify when a card's balance is above a % of its limit.",
    defaults: () => ({ accountId: "", thresholdPct: 30 }),
    preferredTrigger: "daily_check",
  },
  notify_low_balance: {
    label: "Alert on low account balance",
    description: "Notify when an account drops below a dollar threshold.",
    defaults: () => ({ accountId: "", threshold: 100 }),
    preferredTrigger: "daily_check",
  },
  notify_scheduled_miss: {
    label: "Alert on missed scheduled item",
    description: "Notify when a scheduled paycheck / bill hasn't arrived by its expected date.",
    defaults: () => ({ graceDays: 2 }),
    preferredTrigger: "daily_check",
  },
  notify_unusually_large_txn: {
    label: "Alert on unusually large transaction",
    description: "Notify when a txn is N× your median for that merchant.",
    defaults: () => ({ multiplier: 3, lookbackDays: 90 }),
    preferredTrigger: "transaction_arrived",
  },
  propose_recurring_schedule: {
    label: "Propose a scheduled row for recurring transactions",
    description: "After N consecutive similar amounts from the same merchant, suggest setting up a scheduled row.",
    defaults: () => ({ N: 3, tolerance: 5 }),
    preferredTrigger: "transaction_arrived",
  },
  rollover_unused_budget: {
    label: "Roll over unused budget",
    description: "When a period ends, carry leftover budget into the next period (capped optional).",
    defaults: () => ({ budgetId: "", maxRollover: "" }),
    preferredTrigger: "period_rolled_over",
  },
  round_up_to_goal: {
    label: "Round-up to a goal",
    description: "Round every expense up to the nearest dollar (or roundTo) and send the change to a goal.",
    defaults: () => ({ goalId: "", roundTo: 1 }),
    preferredTrigger: "transaction_arrived",
  },
  seasonal_bump: {
    label: "Seasonal budget bump",
    description: "When a specific month starts, add extra to a budget for that period.",
    defaults: () => ({ budgetId: "", monthNumber: 12, bumpAmount: 100 }),
    preferredTrigger: "period_rolled_over",
  },
  set_category: {
    label: "Set category",
    description: "Override the category on matching rows. Fires AFTER merchant rules.",
    defaults: () => ({ category: "" }),
    preferredTrigger: "transaction_arrived",
  },
  split_txn: {
    label: "Split into pieces",
    description: "Reduce the original amount and create child rows for each split.",
    defaults: () => ({ splits: [{ category: "", amount: "", note: "" }] }),
    preferredTrigger: "transaction_arrived",
  },
  sweep_excess_income: {
    label: "Sweep excess income to a goal",
    description: "At period end, send (income − budgeted) to a goal, up to an optional cap.",
    defaults: () => ({ goalId: "", maxSweep: "" }),
    preferredTrigger: "period_rolled_over",
  },
  sweep_to_goal: {
    label: "Sweep fixed $ from paycheck",
    description: "Send a fixed dollar amount to a goal after every income transaction.",
    defaults: () => ({ goalId: "", amount: 100 }),
    preferredTrigger: "income_landed",
  },
};

// Rule builder — trigger picker + conditions + actions.
function RuleBuilderSheet({ open, onClose, rule, vocab, catList = [], accounts = [], budgets = [], goals = [], theme, darkMode, onSave }) {
  const emptyRule = () => ({
    name: "",
    triggerType: "transaction_arrived",
    conditions: [],
    actions: [],
    enabled: true,
  });
  const [form, setForm] = useState(emptyRule);
  useEffect(() => { if (open) setForm(rule ? { ...rule } : emptyRule()); }, [open, rule?.id]);

  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  const smallCls = `px-2 py-1.5 ${theme.inputBg} border ${theme.border} rounded-lg text-xs focus:outline-none focus:border-violet-500`;

  const addCondition = () => setForm(f => ({
    ...f, conditions: [...(f.conditions || []), { field: "merchant", op: "contains", value: "" }],
  }));
  const patchCondition = (i, patch) => setForm(f => ({
    ...f, conditions: f.conditions.map((c, idx) => idx === i ? { ...c, ...patch } : c),
  }));
  const removeCondition = (i) => setForm(f => ({
    ...f, conditions: f.conditions.filter((_, idx) => idx !== i),
  }));

  // Actions — same add/patch/remove pattern. Each action is
  // { kind, params: {...} } where params matches ACTION_META[kind].defaults()
  // shape.
  const addAction = (kind) => setForm(f => ({
    ...f, actions: [
      ...(f.actions || []),
      { kind, params: (ACTION_META[kind]?.defaults || (() => ({})))() },
    ],
  }));
  const patchAction = (i, patch) => setForm(f => ({
    ...f, actions: f.actions.map((a, idx) => idx === i ? { ...a, ...patch } : a),
  }));
  const patchActionParams = (i, patchP) => setForm(f => ({
    ...f, actions: f.actions.map((a, idx) =>
      idx === i ? { ...a, params: { ...(a.params || {}), ...patchP } } : a),
  }));
  const removeAction = (i) => setForm(f => ({
    ...f, actions: f.actions.filter((_, idx) => idx !== i),
  }));

  const availableActions = (vocab?.actions || []);

  const submit = (e) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    onSave({ ...form, name: form.name.trim() });
  };

  return (
    <Sheet open={open} onClose={onClose}
      title={rule?.id ? "Edit rule" : "New rule"} theme={theme}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Name</label>
          <input required value={form.name}
            onChange={e => setForm({ ...form, name: e.target.value })}
            placeholder="Rule name"
            className={inputCls} />
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Trigger</label>
          <select value={form.triggerType}
            onChange={e => setForm({ ...form, triggerType: e.target.value })}
            className={inputCls}>
            {(vocab?.triggers || []).map(t =>
              <option key={t} value={t}>{TRIGGER_LABELS[t] || t}</option>
            )}
          </select>
        </div>

        {/* Conditions */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider`}>Conditions</label>
            <button type="button" onClick={addCondition}
              className="text-[11px] font-semibold text-violet-500 flex items-center gap-1">
              <Plus className="w-3 h-3" /> Add condition
            </button>
          </div>
          {form.conditions?.length === 0 ? (
            <p className={`text-xs ${theme.textSubtle}`}>
              No conditions — rule fires on every event of this trigger.
            </p>
          ) : (
            <div className="space-y-1.5">
              {form.conditions.map((c, i) => (
                <div key={i} className="grid grid-cols-[1fr_100px_1fr_28px] gap-1.5 items-center">
                  <select value={c.field}
                    onChange={e => patchCondition(i, { field: e.target.value })}
                    className={smallCls}>
                    {(vocab?.fields || []).map(f =>
                      <option key={f} value={f}>{FIELD_LABELS[f] || f}</option>
                    )}
                  </select>
                  <select value={c.op}
                    onChange={e => patchCondition(i, { op: e.target.value })}
                    className={smallCls}>
                    {(vocab?.ops || []).map(o =>
                      <option key={o} value={o}>{OP_LABELS[o] || o}</option>
                    )}
                  </select>
                  <input value={c.value}
                    onChange={e => patchCondition(i, { value: e.target.value })}
                    placeholder="value"
                    className={smallCls} />
                  <button type="button" onClick={() => removeCondition(i)}
                    className={`p-1 rounded-md ${theme.textSubtle} hover:text-rose-500`}>
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Actions */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider`}>Actions</label>
            <ActionAddMenu
              available={availableActions}
              onPick={addAction}
              theme={theme} darkMode={darkMode}
            />
          </div>
          {form.actions?.length === 0 ? (
            <p className={`text-xs ${theme.textSubtle}`}>
              No actions yet — pick one from the "+ Add action" menu above.
              A rule with 0 actions is a no-op (never fires).
            </p>
          ) : (
            <div className="space-y-2">
              {form.actions.map((a, i) => {
                const meta = ACTION_META[a.kind] || { label: a.kind, defaults: () => ({}) };
                return (
                  <div key={i} className={`rounded-xl border ${theme.border} ${theme.surface} p-3`}>
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold">{meta.label}</div>
                        {meta.description && (
                          <div className={`text-[11px] ${theme.textSubtle}`}>{meta.description}</div>
                        )}
                      </div>
                      <button type="button" onClick={() => removeAction(i)}
                        title="Remove action"
                        className={`p-1 rounded-md ${theme.textSubtle} hover:text-rose-500 flex-shrink-0`}>
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <ActionParamsEditor
                      kind={a.kind}
                      params={a.params || {}}
                      onPatch={patch => patchActionParams(i, patch)}
                      catList={catList}
                      accounts={accounts}
                      budgets={budgets}
                      goals={goals}
                      currentTrigger={form.triggerType}
                      theme={theme} darkMode={darkMode}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>
            Cancel
          </button>
          <motion.button whileTap={{ scale: 0.97 }} type="submit"
            className="flex-1 bg-violet-500 hover:bg-violet-600 text-white py-2.5 rounded-xl text-sm font-semibold">
            {rule?.id ? "Save" : "Create"}
          </motion.button>
        </div>
      </form>
    </Sheet>
  );
}

export { AutomationsPanel };
