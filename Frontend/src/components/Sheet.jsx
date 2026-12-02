// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sheet — the app's one-and-only bottom-drawer-on-mobile / centered-
// modal-on-desktop container. Extracted verbatim from App.jsx.
//
// ⚠ Load-bearing dual render per CLAUDE.md: "Don't try to unify these
// with just CSS — framer-motion transforms override Tailwind translate
// utilities." The mobile path uses `y: "100%"` slide animations; the
// desktop path uses `scale` + flex-centered container. Moving the file
// doesn't touch that — mobile + desktop code paths stay as-is. The
// isDesktop hook decides at render time via matchMedia.
//
// `useIsDesktop` ships from the same file because (a) it's Sheet's
// primary consumer, and (b) co-locating them keeps the "any viewport
// decision for a modal/drawer lives here" rule intact. App.jsx and
// its sub-components import both from this module.

import React, { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X } from "lucide-react";

// ─── useIsDesktop ─────────────────────────────────────────────────────
// Tracks whether viewport is ≥ lg (1024px). Updates on resize. Shared
// across Sheet and any component that needs to branch on viewport
// (SettingsPanel, UsersPanel, Shell).
export function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1024px)").matches
      : false
  );
  useEffect(() => {
    const mql = window.matchMedia("(min-width: 1024px)");
    const handler = (e) => setIsDesktop(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);
  return isDesktop;
}

// ─── Sheet ────────────────────────────────────────────────────────────
// Mobile: bottom drawer, slide-up.
// Desktop: centered modal, scale+fade. Wrapping flex div handles the
// centering so framer-motion's transform doesn't fight CSS centering.
export function Sheet({ open, onClose, title, theme, children }) {
  const isDesktop = useIsDesktop();

  useEffect(() => {
    if (!open) return;
    const h = e => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", h);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", h);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);

  // The inner panel content — shared between mobile drawer and desktop modal
  const panel = (
    <>
      {!isDesktop && (
        <div className="flex justify-center pt-3 pb-1">
          <div className={`w-10 h-1.5 rounded-full ${theme.textSubtle === "text-slate-500" ? "bg-slate-300" : "bg-slate-700"} opacity-50`} />
        </div>
      )}
      <div className={`sticky top-0 ${theme.surface} px-5 py-3 flex items-center justify-between border-b ${theme.border} z-10`}>
        <h3 className="font-semibold text-base">{title}</h3>
        <button onClick={onClose} className={`p-1.5 rounded-full ${theme.hover}`}>
          <X className={`w-5 h-5 ${theme.textSubtle}`} />
        </button>
      </div>
      <div className={`p-5 ${isDesktop ? "" : "pb-[calc(20px+env(safe-area-inset-bottom))]"}`}>
        {children}
      </div>
    </>
  );

  return (
    <AnimatePresence>
      {open && (
        <>
          {/* Backdrop */}
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[60]"
            onClick={onClose} />

          {isDesktop ? (
            // ── Desktop: flex-centered modal, scale+fade animation ──
            // Wrapping div handles centering so framer-motion's transform
            // (scale) doesn't fight CSS translate-based centering.
            <div className="fixed inset-0 z-[61] flex items-center justify-center p-6 pointer-events-none">
              <motion.div
                initial={{ scale: 0.94, opacity: 0 }}
                animate={{ scale: 1,    opacity: 1 }}
                exit={{    scale: 0.94, opacity: 0 }}
                transition={{ type: "spring", damping: 26, stiffness: 320 }}
                className={`pointer-events-auto w-full max-w-md max-h-[85vh] overflow-y-auto rounded-3xl shadow-2xl ${theme.surface} ${theme.text}`}
              >
                {panel}
              </motion.div>
            </div>
          ) : (
            // ── Mobile: bottom drawer, slide-up animation (UNCHANGED) ──
            <motion.div
              initial={{ y: "100%", opacity: 0.8 }}
              animate={{ y: 0,      opacity: 1 }}
              exit={{    y: "100%", opacity: 0.8 }}
              transition={{ type: "spring", damping: 32, stiffness: 320 }}
              className={`fixed left-0 right-0 bottom-0 z-[61] ${theme.surface} ${theme.text} rounded-t-3xl shadow-2xl max-h-[92vh] overflow-y-auto`}
            >
              {panel}
            </motion.div>
          )}
        </>
      )}
    </AnimatePresence>
  );
}
