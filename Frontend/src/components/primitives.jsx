// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Low-level UI primitives extracted verbatim from App.jsx. All five are
// stateless-or-self-contained — no context, no closures over app
// scope, no sibling data dependencies. Shared here because they're
// reused across almost every tab and they have no cross-file coupling
// of their own.
//
// `KpiCard` depends on `AnimatedNumber` which is why both live in this
// file. The two always ship together anyway (every KPI card uses the
// animated counter under the hood).

import React, { useState, useEffect } from "react";
import { motion, animate as framerAnimate } from "framer-motion";
import { fmt } from "../utils/format.js";

// ─── AnimatedNumber ───────────────────────────────────────────────────
// Smoothly tweens the displayed number from its current value to a new
// one over `duration` seconds. Returns a Fragment so it can slot into
// text runs without a wrapping element. `format` defaults to `fmt`
// (currency); pass a different formatter for non-currency uses.
export function AnimatedNumber({ value, format = fmt, duration = 0.9 }) {
  const [display, setDisplay] = useState(value);
  useEffect(() => {
    const controls = framerAnimate(display, value, {
      duration, ease: [0.22, 1, 0.36, 1],
      onUpdate: (v) => setDisplay(v),
    });
    return () => controls.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return <>{format(display)}</>;
}

// ─── ProgressBar ──────────────────────────────────────────────────────
// Thin bar with an animated fill. Used by budget usage, loan payoff,
// goal progress, etc. Capped at 100% by the width calculation so an
// over-budget value doesn't overflow the bar visually.
export function ProgressBar({ value, color = "bg-emerald-500", darkMode, height = "h-2", delay = 0 }) {
  return (
    <div className={`${height} ${darkMode ? "bg-slate-800" : "bg-slate-100"} rounded-full overflow-hidden`}>
      <motion.div
        initial={{ width: 0 }}
        animate={{ width: `${Math.min(value, 100)}%` }}
        transition={{ duration: 1.1, delay, ease: [0.22, 1, 0.36, 1] }}
        className={`h-full ${color} rounded-full`}
      />
    </div>
  );
}

// ─── IconButton ───────────────────────────────────────────────────────
// Round, press-on-tap wrapper around any icon. Uses `theme.hover` so
// the hover tint matches the surrounding surface in both light and
// dark modes.
export function IconButton({ children, onClick, theme }) {
  return (
    <motion.button onClick={onClick} whileTap={{ scale: 0.85 }} className={`p-2 rounded-full ${theme.hover}`}>
      {children}
    </motion.button>
  );
}

// ─── KpiCard ──────────────────────────────────────────────────────────
// Dashboard "big number" card. Renders a color-tinted icon badge, the
// value (through AnimatedNumber for the tween-up), and a subtitle
// label. `color` picks one of the five palette slots; unknown colors
// fall back to emerald. Negative values draw the value in rose.
//
// Click target: whole card fires `onClick` (used by the fullscreen-KPI
// modal on desktop). Palette keys are literal strings referenced from
// call sites — DON'T rename them without sweeping callers.
export function KpiCard({ label, value, icon: Icon, color, negative, theme, darkMode, format = fmt, onClick }) {
  const palette = {
    emerald: { bg: darkMode ? "bg-emerald-500/20" : "bg-emerald-50", icon: "text-emerald-500" },
    amber:   { bg: darkMode ? "bg-amber-500/20"   : "bg-amber-50",   icon: "text-amber-500"   },
    rose:    { bg: darkMode ? "bg-rose-500/20"     : "bg-rose-50",    icon: "text-rose-500"    },
    violet:  { bg: darkMode ? "bg-violet-500/20"   : "bg-violet-50",  icon: "text-violet-500"  },
    sky:     { bg: darkMode ? "bg-sky-500/20"       : "bg-sky-50",     icon: "text-sky-500"     },
  };
  const p = palette[color] || palette.emerald;
  return (
    <motion.button
      variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0 } }}
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className={`w-full text-left p-4 rounded-2xl ${theme.surface} border ${theme.border} shadow-sm`}
    >
      <div className={`w-10 h-10 rounded-xl ${p.bg} flex items-center justify-center mb-3`}>
        <Icon className={`w-5 h-5 ${p.icon}`} />
      </div>
      <div className={`text-xl font-bold private-amount ${negative ? "text-rose-500" : ""}`} tabIndex={0}>
        <AnimatedNumber value={Number(value)} format={format} duration={0.7} />
      </div>
      <div className={`text-xs font-medium ${theme.textSubtle} mt-0.5`}>{label}</div>
    </motion.button>
  );
}

// ─── Toggle ───────────────────────────────────────────────────────────
// Standard iOS-style switch. Violet when on, slate when off. Spring
// animation on the thumb. Supports `disabled` for sections that are
// gated (e.g. email notifs when EMAIL_CONFIG=disabled).
export function Toggle({ checked, onChange, disabled, darkMode }) {
  return (
    <button type="button" onClick={() => !disabled && onChange(!checked)}
      disabled={disabled}
      className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${
        disabled ? "opacity-50 cursor-not-allowed" : ""
      } ${checked ? "bg-violet-500" : darkMode ? "bg-slate-700" : "bg-slate-300"}`}>
      <motion.div animate={{ x: checked ? 20 : 0 }} transition={{ type: "spring", damping: 25, stiffness: 500 }}
        className="absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm" />
    </button>
  );
}
