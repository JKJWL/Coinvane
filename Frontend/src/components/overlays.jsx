// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Two app-wide overlay primitives extracted from App.jsx:
//   1. ToastProvider + useToast — global toast queue, three severity
//      tones, top-centered on every surface. The Provider must wrap
//      the whole authed tree in App() so every component below can
//      call useToast() and get a push fn back.
//   2. ConfirmDialog — in-app replacement for window.confirm for
//      destructive actions. Themed, framer-animated, Escape/Enter
//      keybound.
//
// Behavior is bit-identical to the inline versions — only the import
// path changed. useToast returns null when called outside a Provider
// (default React Context behavior), so every caller already uses
// `toast?.(...)` optional-chain.

import React, { useState, useCallback, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Check, AlertCircle, AlertTriangle } from "lucide-react";

// ─── Toast ────────────────────────────────────────────────────────────
// Provider wraps the whole authed app. `useToast()` returns the push
// function: `toast(msg, type)` where type is "success" (default),
// "error", or "warning". Toasts auto-dismiss after 3 seconds.
const ToastCtx = React.createContext(null);

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const push = useCallback((msg, type = "success") => {
    const id = Date.now() + Math.random();
    setToasts(t => [...t, { id, msg, type }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 3000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed top-0 left-0 right-0 z-[80] flex flex-col items-center pointer-events-none px-4 pt-2">
        <AnimatePresence>
          {toasts.map(t => (
            <motion.div key={t.id}
              initial={{ y: -60, opacity: 0, scale: 0.9 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              exit={{ y: -40, opacity: 0, scale: 0.9 }}
              transition={{ type: "spring", damping: 20, stiffness: 300 }}
              className="mb-2 pointer-events-auto"
            >
              <div className={`flex items-center gap-2 px-4 py-3 rounded-full shadow-lg text-white text-sm font-medium ${
                t.type === "error" ? "bg-rose-500/95" :
                t.type === "warning" ? "bg-amber-500/95" :
                "bg-emerald-500/95"
              }`}>
                {t.type === "success" && <Check className="w-4 h-4" />}
                {t.type === "error" && <AlertCircle className="w-4 h-4" />}
                {t.type === "warning" && <AlertTriangle className="w-4 h-4" />}
                {t.msg}
              </div>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => React.useContext(ToastCtx);

// ─── ConfirmDialog ────────────────────────────────────────────────────
// In-app replacement for window.confirm for destructive actions.
// Matches the app's design language (Sheet-like backdrop, rounded
// modal, themed) and is more visually impactful than the native
// dialog, which can blend into the browser chrome and be dismissed
// without the user really noticing.
//
// Usage:
//   <ConfirmDialog open={!!toDelete} ... />
// Always rendered (open controls visibility) so AnimatePresence can
// run the enter/exit transitions cleanly.
export function ConfirmDialog({
  open, onConfirm, onCancel, theme, darkMode,
  title = "Are you sure?",
  message,
  confirmLabel = "Delete",
  cancelLabel = "Cancel",
  destructive = true,
  busy = false,
}) {
  // Hold the LATEST callbacks in refs so the effect's dep array only
  // depends on `open`. Every ancestor re-render normally hands us fresh
  // arrow-fn refs for onConfirm/onCancel (they're inline in the JSX),
  // which used to force this effect to tear down + re-run — including
  // during framer-motion's exit animation, which pollutes the global
  // projection tracker and can freeze motion.div's on other tabs at
  // opacity:0 the next time the user navigates. Refs remove the fake
  // dep churn without changing behavior.
  const onConfirmRef = useRef(onConfirm);
  const onCancelRef  = useRef(onCancel);
  useEffect(() => { onConfirmRef.current = onConfirm; });
  useEffect(() => { onCancelRef.current  = onCancel;  });
  useEffect(() => {
    if (!open) return;
    const h = (e) => {
      if (e.key === "Escape") onCancelRef.current?.();
      if (e.key === "Enter")  onConfirmRef.current?.();
    };
    document.addEventListener("keydown", h);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", h);
      document.body.style.overflow = "";
    };
  }, [open]);

  const confirmCls = destructive
    ? "bg-rose-500 hover:bg-rose-600 text-white shadow-sm shadow-rose-500/30"
    : "bg-violet-500 hover:bg-violet-600 text-white shadow-sm shadow-violet-500/30";

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[70]"
            onClick={busy ? undefined : onCancel}
          />
          <div className="fixed inset-0 z-[71] flex items-center justify-center p-6 pointer-events-none">
            <motion.div
              initial={{ scale: 0.92, opacity: 0, y: 8 }}
              animate={{ scale: 1,    opacity: 1, y: 0 }}
              exit={{    scale: 0.92, opacity: 0, y: 8 }}
              transition={{ type: "spring", damping: 26, stiffness: 320 }}
              className={`pointer-events-auto w-full max-w-sm ${theme.surface} ${theme.text} rounded-3xl shadow-2xl border ${theme.border} overflow-hidden`}
            >
              <div className="p-6 text-center">
                {destructive && (
                  <div className={`mx-auto w-12 h-12 rounded-full flex items-center justify-center mb-3 ${
                    darkMode ? "bg-rose-500/15" : "bg-rose-50"
                  }`}>
                    <AlertCircle className="w-6 h-6 text-rose-500" />
                  </div>
                )}
                <h3 className="font-semibold text-base mb-1">{title}</h3>
                {message && (
                  <p className={`text-sm ${theme.textMuted} leading-relaxed whitespace-pre-line`}>{message}</p>
                )}
              </div>
              <div className={`flex gap-2 px-5 pb-5`}>
                <button
                  type="button" onClick={onCancel} disabled={busy}
                  className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border} ${theme.hover} disabled:opacity-50`}
                >
                  {cancelLabel}
                </button>
                <motion.button
                  whileTap={{ scale: 0.97 }} onClick={onConfirm} disabled={busy}
                  className={`flex-1 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60 ${confirmCls}`}
                >
                  {busy ? "Working…" : confirmLabel}
                </motion.button>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  );
}
