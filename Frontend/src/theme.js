// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Light + dark theme palettes extracted from App.jsx. Pure objects —
// Tailwind class strings keyed by role. Imported once in App.jsx's
// Shell and threaded down as a `theme` prop to every rendered
// component (per CLAUDE.md: "Theme is a prop, not Context").
//
// If you add a new role, add it to BOTH LIGHT and DARK so every
// consumer that reaches for `theme.newThing` finds a value in either
// mode.

export const LIGHT = {
  bg: "bg-slate-50", surface: "bg-white", surfaceAlt: "bg-slate-50",
  border: "border-slate-200", text: "text-slate-900",
  textMuted: "text-slate-600", textSubtle: "text-slate-500",
  hover: "hover:bg-slate-100", inputBg: "bg-white",
  chartAxis: "#94a3b8", tooltipBg: "#ffffff", tooltipBorder: "#e2e8f0",
  divide: "divide-slate-100",
};

export const DARK = {
  bg: "bg-slate-950", surface: "bg-slate-900", surfaceAlt: "bg-slate-800",
  border: "border-slate-800", text: "text-slate-100",
  textMuted: "text-slate-400", textSubtle: "text-slate-500",
  hover: "hover:bg-slate-800", inputBg: "bg-slate-800",
  chartAxis: "#64748b", tooltipBg: "#1e293b", tooltipBorder: "#334155",
  divide: "divide-slate-800",
};
