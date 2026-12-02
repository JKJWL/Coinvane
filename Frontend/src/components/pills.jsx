// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Five tiny stateless row-adornment pills + one marker icon, extracted
// verbatim from App.jsx. Every one is a pure props-in → JSX-out render
// helper — no state, no context, no closures. Each returns null when
// its primary flag is falsy so call sites can render them
// unconditionally without an outer `&&` guard.
//
// All five share the same two-size system: `sm` (default — fits the
// register row) and `xs` (tighter — fits inside the budget-card
// drill-down list).

import React from "react";
import { Image as ImageIcon } from "lucide-react";

// Shared pill sizing. Pulled into a helper so the four
// pill-shaped variants stay visually identical.
const pillSizeClasses = (size) =>
  size === "xs"
    ? "text-[9px] px-1.5 py-px"
    : "text-[10px] px-1.5 py-0.5";

// ─── PendingPill ──────────────────────────────────────────────────────
// Amber chip on transactions the bank reports as `pending: true`. Plaid
// posts them as pending first, then as settled; the pill drops off
// automatically when that happens. Used on every transaction surface.
export function PendingPill({ pending, darkMode, size = "sm" }) {
  if (!pending) return null;
  return (
    <span className={`inline-flex items-center gap-1 ${pillSizeClasses(size)} rounded-full font-semibold uppercase tracking-wide ${
      darkMode ? "bg-amber-500/15 text-amber-400" : "bg-amber-50 text-amber-700"
    }`}>
      <span className="w-1 h-1 rounded-full bg-amber-500" />
      Pending
    </span>
  );
}

// ─── TransferPill ─────────────────────────────────────────────────────
// Blue chip on transactions that represent internal transfers between
// two of the user's own accounts. These rows exist in the DB (their
// account balances still need to reflect them) but they don't count
// toward income or budget spending. Rendered anywhere a Pending pill
// can appear.
export function TransferPill({ isTransfer, darkMode, size = "sm" }) {
  if (!isTransfer) return null;
  return (
    <span className={`inline-flex items-center gap-1 ${pillSizeClasses(size)} rounded-full font-semibold uppercase tracking-wide ${
      darkMode ? "bg-sky-500/15 text-sky-400" : "bg-sky-50 text-sky-700"
    }`}>
      <span className="w-1 h-1 rounded-full bg-sky-500" />
      Transfer
    </span>
  );
}

// ─── ScheduledPill ────────────────────────────────────────────────────
// Indigo chip for user-scheduled (future / expected) transactions.
// Distinct from Pending (amber, Plaid-reported) so the user can tell
// "not settled yet" from "I planned this ahead". Once sync.js adopts
// the row on a matching real transaction, the pill disappears.
export function ScheduledPill({ isScheduled, darkMode, size = "sm" }) {
  if (!isScheduled) return null;
  return (
    <span className={`inline-flex items-center gap-1 ${pillSizeClasses(size)} rounded-full font-semibold uppercase tracking-wide ${
      darkMode ? "bg-indigo-500/15 text-indigo-400" : "bg-indigo-50 text-indigo-700"
    }`}>
      <span className="w-1 h-1 rounded-full bg-indigo-500" />
      Scheduled
    </span>
  );
}

// ─── ReceiptMarker ────────────────────────────────────────────────────
// Small pink image outline shown next to a transaction's amount when
// it has a receipt attachment. Purely visual — the actual receipt is
// opened from the detail sheet. Kept intentionally minimal (no chip,
// no label) so the row layout doesn't shift.
export function ReceiptMarker({ hasAttachment }) {
  if (!hasAttachment) return null;
  return (
    <span title="Receipt attached" className="inline-flex items-center">
      <ImageIcon className="w-3.5 h-3.5 text-pink-500" strokeWidth={2} />
    </span>
  );
}

// ─── AutomationErrorPill ──────────────────────────────────────────────
// Red sticky pill on transactions where an automation errored. Per user
// spec the ONLY way to clear this is to acknowledge the error in the
// Automations tab — tapping the pill here does not clear it. Tooltip on
// hover tells the user where to go.
export function AutomationErrorPill({ hasError, darkMode, size = "sm" }) {
  if (!hasError) return null;
  return (
    <span
      title="Rule error — see Automation history"
      className={`inline-flex items-center gap-1 ${pillSizeClasses(size)} rounded-full font-semibold uppercase tracking-wide cursor-help ${
        darkMode ? "bg-rose-500/15 text-rose-400" : "bg-rose-50 text-rose-700"
      }`}>
      <span className="w-1 h-1 rounded-full bg-rose-500" />
      Error
    </span>
  );
}
