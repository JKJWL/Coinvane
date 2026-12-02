// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Chrome / navigation components extracted from App.jsx:
//   - NotificationsBell   — top-right bell with unread badge + dropdown
//   - MoreMenu            — overflow dropdown for tabs that don't fit
//                           in the primary nav
//   - SidebarGroup        — one account/asset group on the desktop
//                           sidebar (cash / credit / investment / loan
//                           / assets)
//   - KpiPeriodChips      — MTD/YTD/1M/3M/1Y/ALL chip row shared by the
//                           Cashflow + Spending-by-Category KPI cards
//
// All four have no app-scope closures and no cross-component state —
// every piece of data they need comes from props or (NotificationsBell
// only) useData for the live notifications list.

import React, { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Bell, ChevronDown } from "lucide-react";
import { api } from "../api/client.js";
import { useData } from "../context/DateContext.jsx";
import { fmt, fmtShort, stripDedupMarker } from "../utils/format.js";
import { IconButton } from "./primitives.jsx";

// ─── NotificationsBell ────────────────────────────────────────────────
// Top-right bell icon with an unread badge. Click opens a dropdown
// listing every notification. Also syncs the installed-PWA app-icon
// badge via the Web Badging API when unread count changes — the SW
// also sets it on push arrival, but this handler catches "user
// marked read in another tab" too.
export function NotificationsBell({ theme, darkMode }) {
  const { notifications, refreshAll } = useData();
  const [open, setOpen] = useState(false);
  const unread = notifications.filter(n => !n.readAt).length;

  // Keep the installed-PWA app-icon badge in sync with the in-app
  // unread count. The service worker also sets it when a push arrives,
  // but the SW's number goes stale as soon as the user marks anything
  // read in another tab / on another device — reconciling here catches
  // that. No-op on browsers without the Badging API (all desktop
  // Firefox, Safari on Mac, tab-only Chrome).
  //
  // GUARD: skip the very first render pass so a badge the SW set
  // while the app was closed isn't immediately wiped by an initial
  // unread=0 read that hasn't yet reflected the just-fetched data.
  // Once real fetches start updating the count, the effect syncs
  // normally (whether unread stays 0 or moves).
  const badgeSyncMountRef = useRef(true);
  useEffect(() => {
    if (badgeSyncMountRef.current) { badgeSyncMountRef.current = false; return; }
    if (typeof navigator === "undefined" || !("setAppBadge" in navigator)) return;
    (unread > 0
      ? navigator.setAppBadge(unread)
      : navigator.clearAppBadge()
    ).catch(() => { /* denied / unsupported — nothing we can do */ });
  }, [unread]);

  return (
    <div className="relative">
      <IconButton theme={theme} onClick={() => setOpen(!open)}>
        <div className="relative">
          <Bell className={`w-5 h-5 ${theme.textMuted}`} />
          {unread > 0 && (
            <span className="absolute -top-1 -right-1 w-4 h-4 bg-rose-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center">
              {unread}
            </span>
          )}
        </div>
      </IconButton>
      <AnimatePresence>
        {open && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
            <motion.div initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -5 }}
              className={`absolute right-0 mt-2 w-80 ${theme.surface} rounded-2xl shadow-xl border ${theme.border} z-50 max-h-96 overflow-y-auto`}>
              <div className={`px-4 py-3 border-b ${theme.border} flex items-center justify-between`}>
                <h3 className="font-semibold text-sm">Notifications</h3>
                {unread > 0 && (
                  <button onClick={async () => { await api.markAllNotificationsRead(); refreshAll(); }}
                    className="text-xs text-violet-500 font-medium">Mark all read</button>
                )}
              </div>
              {notifications.length === 0 ? (
                <div className={`px-4 py-8 text-center text-sm ${theme.textSubtle}`}>No notifications</div>
              ) : (
                <div className={`divide-y ${theme.divide}`}>
                  {notifications.map(n => (
                    <div key={n.id} className={`px-4 py-3 ${!n.readAt ? (darkMode ? "bg-violet-500/10" : "bg-violet-50/50") : ""}`}>
                      <div className="text-sm font-medium">{n.title}</div>
                      {n.body && <div className={`text-xs ${theme.textMuted} mt-0.5`}>{stripDedupMarker(n.body)}</div>}
                      <div className={`text-xs ${theme.textSubtle} mt-1`}>{new Date(n.createdAt).toLocaleString()}</div>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── MoreMenu ─────────────────────────────────────────────────────────
// Overflow dropdown for desktop tabs that don't fit in the primary nav.
// When the active tab lives inside the overflow list, the pill shows
// that tab's icon + label (so the user still sees where they are);
// otherwise it reads "More".
export function MoreMenu({ tabs, activeTab, setTab, theme, darkMode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const active = tabs.find(t => t.id === activeTab);
  useEffect(() => {
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen(!open)}
        className={`relative flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition ${
          active ? (darkMode ? "text-violet-400" : "text-violet-700") : `${theme.textMuted} ${theme.hover}`
        }`}>
        {active
          ? <><active.icon className="w-4 h-4 relative" /><span className="relative">{active.label}</span></>
          : <><span>More</span><ChevronDown className="w-4 h-4" /></>
        }
      </button>
      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -5 }}
            className={`absolute top-full mt-1 right-0 w-48 ${theme.surface} border ${theme.border} rounded-xl shadow-lg overflow-hidden z-30`}>
            {tabs.map(t => (
              <button key={t.id} onClick={() => { setTab(t.id); setOpen(false); }}
                className={`w-full flex items-center gap-2 px-3 py-2.5 text-sm ${theme.hover} ${activeTab === t.id ? "text-violet-500 font-semibold" : ""}`}>
                <t.icon className="w-4 h-4" /> {t.label}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── SidebarGroup ─────────────────────────────────────────────────────
// One account / asset group on the desktop sidebar. Two calling
// patterns:
//   <SidebarGroup type=... accounts={accounts} ...>
//     filter the full accounts list by type — used for cash / credit /
//     investment / loan.
//   <SidebarGroup items={[{id,name,institution,balance},...]} ...>
//     render the supplied items as-is (used for Assets, which live in
//     a separate table but share the sidebar layout).
// Renders nothing when there's nothing to show.
export function SidebarGroup({ type, label, icon: Icon, accounts, theme, items }) {
  const visible = items ? items : accounts.filter(a => a.type === type);
  if (!visible.length) return null;
  const total = visible.reduce((s, a) => s + Number(a.balance), 0);
  return (
    <div className="mb-5">
      <div className="flex items-center justify-between mb-2 px-1">
        <div className="flex items-center gap-2">
          <Icon className={`w-4 h-4 ${theme.textSubtle}`} />
          <span className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider`}>{label}</span>
        </div>
        <span className={`text-sm font-semibold private-amount ${total < 0 ? "text-rose-500" : ""}`} tabIndex={0}>{fmt(total)}</span>
      </div>
      <div className="space-y-0.5">
        {visible.map(acc => (
          <div key={acc.id} className={`w-full flex items-center justify-between p-2 rounded-md ${theme.hover}`}>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium truncate private-name" tabIndex={0}>{acc.name}</div>
              <div className={`text-xs ${theme.textSubtle} truncate private-name`} tabIndex={0}>{acc.institution}</div>
            </div>
            <span className={`text-sm font-semibold ml-2 flex-shrink-0 private-amount ${Number(acc.balance) < 0 ? "text-rose-500" : ""}`} tabIndex={0}>
              {fmtShort(Number(acc.balance))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── KpiPeriodChips ───────────────────────────────────────────────────
// Chip pill row shared by every KPI card with a period selector
// (Net Worth, Cashflow, Spending-by-Category). `expanded` swaps to a
// slightly larger tap target when the card is rendered inside the
// fullscreen modal. `exclude` is a list of period ids to hide (e.g.
// an MTD-only chart can exclude 1y / 3m).
//
// The underlying period list is kept local to this file because no
// other component reads it — if NetWorthChart or a future caller
// wants the same list, import this module.
const KPI_PERIODS = [
  { id: "all", label: "ALL" },
  { id: "mtd", label: "MTD" },
  { id: "ytd", label: "YTD" },
  { id: "1m",  label: "1M"  },
  { id: "3m",  label: "3M"  },
  { id: "1y",  label: "1Y"  },
];

export function KpiPeriodChips({ range, setRange, theme, darkMode, expanded, exclude }) {
  const size = expanded ? "px-3 py-1.5 text-xs" : "px-2.5 py-1 text-[11px]";
  const excludeSet = new Set(exclude || []);
  const periods = KPI_PERIODS.filter(p => !excludeSet.has(p.id));
  return (
    <div className={`flex items-center gap-1 p-1 rounded-full overflow-x-auto no-scrollbar ${
      darkMode ? "bg-slate-800" : "bg-slate-100"
    }`}>
      {periods.map(p => {
        const active = range === p.id;
        return (
          <button key={p.id} onClick={() => setRange(p.id)}
            className={`${size} rounded-full font-semibold whitespace-nowrap transition ${
              active ? "bg-violet-500 text-white" : theme.textMuted
            }`}>
            {p.label}
          </button>
        );
      })}
    </div>
  );
}
