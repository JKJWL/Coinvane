// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pure formatting helpers extracted from App.jsx. No React, no state,
// no closures over app-scope variables. Safe to import from anywhere.
//
// Everything in this file was moved verbatim from App.jsx — behavior is
// bit-identical, signatures unchanged. If you change a formatter here,
// every call site in App.jsx inherits the change.

// ─── Currency + short-form amount formatters ───────────────────────────
export function fmtCurrency(n, currency = "USD") {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency, minimumFractionDigits: 2,
  }).format(Number(n || 0));
}

export function fmtShort(n) {
  n = Number(n || 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1000000) return `${sign}$${(abs / 1000000).toFixed(1)}M`;
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(1)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

// Short alias used as a default-parameter value in several components
// (e.g. `format = fmt`). Keeping the one-letter name so call sites don't
// have to change.
export const fmt = fmtCurrency;

// ─── Notification body de-dup marker strip ─────────────────────────────
// Server appends a zero-width-space + "[dedup:…]" tag to the body of
// some notifications so the once-per-day-per-title dedup can distinguish
// otherwise-identical rows. Users should never see it rendered.
export function stripDedupMarker(body) {
  if (!body) return "";
  return String(body).replace(/\s*​?\[dedup:[^\]]+\]\s*$/, "").trim();
}

// ─── KPI chip range → { from, to } date strings ────────────────────────
// Used by NetWorthChart, Cashflow, Spending-by-category to translate the
// "mtd/ytd/1m/3m/1y/all" chip row into query-string bounds. Returns an
// empty object for "all" (= no date filter) so the caller can spread it.
// Today's date as "YYYY-MM-DD" in the USER's local timezone — NOT UTC.
//
// Why this matters: `new Date().toISOString().slice(0, 10)` returns UTC.
// For a user in America (negative-UTC), at 7 PM EST on Dec 31 the UTC
// date is already Jan 1 — so a form's "today" default comes out as
// Jan 1, dropping a transaction into the wrong tax year / wrong budget
// period / wrong YoY bucket. Same off-by-one hits any evening in a
// negative-UTC timezone, year boundary just makes it most visible.
//
// Mirrors backend `budget-utils.js::isoDate` which exists for the same
// reason. Use this ANYWHERE a form needs "today" to mean the user's
// local calendar today.
export function todayLocal() {
  return isoDateLocal(new Date());
}

// Format a Date instance as "YYYY-MM-DD" using LOCAL getters. Safe
// for any Date (not just "now"). Zero-padded so string comparison +
// DATE_FORMAT lexicographic ordering works across month/year boundary.
export function isoDateLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// Parse a "YYYY-MM-DD" string as LOCAL midnight — NOT UTC.
//
// Why this exists: `new Date("2026-12-08")` parses as UTC midnight. In
// a negative-UTC timezone (America), that Date represents late evening
// of Dec 7 in local time, so any downstream formatter (relative time,
// day-name, etc.) reads it as "Dec 7" or "Yesterday". The row was
// actually stored as "2026-12-08" and should display as Dec 8.
//
// Pass raw date strings from the API (plain "YYYY-MM-DD", or ISO with
// time stripped) through this before handing to Date math / display.
// Returns null on anything unparseable so call sites can fall back to
// the original `new Date(x)` behavior for non-date-string inputs
// (Date instances, timestamps, ISO with real time component, etc.).
//
// Mirrors backend `budget-utils.js::parseLocalDate` + `bill-utils.js
// ::parseLocalDate` which exist for the same reason.
export function parseLocalDate(s) {
  if (!s) return null;
  // Accept a Date object directly (idempotent — frequent in paths
  // that mix raw strings with pre-parsed values).
  if (s instanceof Date) return s;
  const str = String(s);
  // Only treat leading YYYY-MM-DD as local; anything with an explicit
  // time component (e.g. "2026-12-08T14:30:00Z") is a real instant and
  // should keep normal Date semantics.
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]|$)/.exec(str);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (!y || !mo || !d) return null;
  // If the input has a time component, let the normal Date parser handle
  // it — we only rewrite date-only strings to local midnight.
  if (str.length > 10 && /[T\s]/.test(str[10])) return null;
  return new Date(y, mo - 1, d);
}

export function kpiRangeToDates(range) {
  if (!range || range === "all") return {};
  const now = new Date();
  const to = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  let from = null;
  if (range === "mtd") {
    from = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  } else if (range === "ytd") {
    from = `${now.getFullYear()}-01-01`;
  } else if (range === "1m" || range === "3m" || range === "1y") {
    const months = { "1m": 1, "3m": 3, "1y": 12 }[range];
    // Day-clamping setMonth — bare `d.setMonth(d.getMonth() - 1)` on
    // Mar 31 rolls to Mar 3 (via Feb 31 overflow) and returns 28 days
    // instead of a month. Clamp to the target month's actual length.
    const d = new Date(now);
    d.setDate(1);
    d.setMonth(d.getMonth() - months);
    const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(now.getDate(), lastDay));
    from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  return from ? { from, to } : {};
}

// ─── Budget-period label + cadence helpers ─────────────────────────────
// Three pieces always live together: the day-name lookup for the Weekly
// subtitle, the full period list for the picker, and the two formatters
// that read a saved period + days-count and render a label / cadence
// phrase.
const WEEK_DAY_NAMES = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];

export function getBudgetPeriods(weekStart = 0) {
  const dayName = WEEK_DAY_NAMES[((Number(weekStart) || 0) % 7 + 7) % 7];
  return [
    { id: "weekly",      label: "Weekly",       desc: `Resets every ${dayName}` },
    { id: "biweekly",    label: "Bi-weekly",    desc: "Resets every 2 weeks" },
    { id: "semimonthly", label: "Twice a month",desc: "Resets on the 1st & 15th" },
    { id: "monthly",     label: "Monthly",      desc: "Resets on the 1st" },
    { id: "yearly",      label: "Yearly",       desc: "Resets January 1" },
    { id: "custom",      label: "Custom…",      desc: "Choose your own interval" },
  ];
}

// Back-compat alias for the few places that just need labels (no
// day-name in subtitles). Kept module-local so fmtPeriodLabel doesn't
// have to thread weekStart through its callers.
const BUDGET_PERIODS = getBudgetPeriods(0);

export function fmtPeriodLabel(period, days) {
  if (period === "custom" && days) return `Every ${days}d`;
  return BUDGET_PERIODS.find(p => p.id === period)?.label || "Monthly";
}

// Cadence phrase for "Resets ___" sentences (lowercase, grammatical).
// The previous `.replace("ly", " ly")` trick produced "week ly" /
// "month ly", hence the explicit map.
const PERIOD_CADENCE = {
  weekly: "weekly",
  biweekly: "every 2 weeks",
  semimonthly: "on the 1st & 15th",
  monthly: "monthly",
  yearly: "yearly",
};

export function fmtCadence(period, days) {
  if (period === "custom" && days) {
    return `every ${days} day${Number(days) === 1 ? "" : "s"}`;
  }
  return PERIOD_CADENCE[period] || "monthly";
}

// ─── Date-arithmetic helper ────────────────────────────────────────────
// Local-midnight-safe days-between. new Date("YYYY-MM-DD") parses as
// UTC midnight, which shifts the day by one in negative-UTC zones —
// this constructor-based version always parses as local midnight.
export function daysBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const [ay, am, ad] = fromIso.slice(0, 10).split("-").map(Number);
  const [by, bm, bd] = toIso.slice(0, 10).split("-").map(Number);
  const a = new Date(ay, am - 1, ad);
  const b = new Date(by, bm - 1, bd);
  return Math.round((b - a) / (24 * 3600 * 1000));
}
