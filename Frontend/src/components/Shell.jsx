// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Shell - the authed-app orchestrator. Everything the user interacts
// with after sign-in is mounted here or beneath it:
//
//   Top bar: header with Coinvane wordmark, sync button, notifications
//            bell, joint-context dropdown, logout
//   Desktop sidebar: account groups (cash / credit / investment / loan)
//                    + assets group, with the live totals
//   Mobile bottom nav: 5 primary tabs + More overflow
//   Main pane: whichever TabComponent the current tab resolves to
//   Biometric lock gate: full-screen lock shown on cold start when the
//                        user has biometric_lock_enabled and we're on
//                        a mobile PWA; idle-lock after
//                        BIOMETRIC_IDLE_LOCK_MIN minutes.
//   Broadcast banner: owner-authored broadcasts rendered above content
//   Keyboard shortcuts: n = new txn, / = search, [ / ] = month nav on
//                       dashboard KPIs
//
// Shell is the ONLY consumer of every feature tab - that's why all 11
// feature imports live here, not at the App root. App.jsx just decides
// which top-level screen to mount (AuthScreen / LockScreen / Shell /
// JointInviteScreen / MsRedirectScreen / LogoutScreen) and wraps the
// authed tree with ToastProvider + DataProvider.
//
// Public export: Shell (sole external consumer: App root in App.jsx).

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Home, Receipt, PieChart as PieChartIcon, Target, TrendingUp, FileText,
  Settings, Search, RefreshCw, LogOut, Users, Wallet, CreditCard,
  Building2, DollarSign, Car, Calendar, Sparkles,
} from "lucide-react";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import { useToast } from "./overlays.jsx";
import { resurrectPushIfEnabled } from "../push.js";
import { webauthnSupported } from "../webauthn.js";
import { fmt } from "../utils/format.js";
import { LIGHT, DARK } from "../theme.js";
import { AnimatedNumber, IconButton } from "./primitives.jsx";
import { Sheet, useIsDesktop } from "./Sheet.jsx";
import { NotificationsBell, MoreMenu, SidebarGroup } from "./nav.jsx";
import { PlaidLinkButton } from "./PlaidLinkButton.jsx";
import {
  LockScreen, BroadcastBanner, JointContextDropdown,
  BIOMETRIC_IDLE_LOCK_MIN, readUnlockedAt,
} from "../screens.jsx";
// Feature tabs - Shell is the only mounter of each.
import { AssetsPanel, ASSET_KINDS } from "../features/assets.jsx";
import { OverviewTab } from "../features/overview.jsx";
import { TransactionsTab } from "../features/transactions.jsx";
import { AccountsTab } from "../features/accounts.jsx";
import { BudgetsTab } from "../features/budgets.jsx";
import { GoalsTab } from "../features/goals.jsx";
import { BillsTab } from "../features/bills.jsx";
import { InvestmentsTab } from "../features/investments.jsx";
import { NotesTab } from "../features/notes.jsx";
import { AutomationsPanel } from "../features/automations.jsx";
import { SettingsPanel, UsersPanel } from "../features/settings.jsx";

// ─── Shell ────────────────────────────────────────────────────────────────────
// ── Biometric app-lock (D12) — mobile-only PWA feature ────────────────────
// Renders a full-screen lock over the entire app until the user unlocks
// with FaceID / TouchID / Windows Hello. Only ever shown when the user
// has biometric_lock_enabled=true AND has at least one enrolled
// credential. Skipped on desktop even if enabled (shouldn't happen —
// the settings toggle is mobile-only — but defensive).
//
// The JWT itself is untouched — an expired session still redirects to
// the normal Google sign-in flow at api/client.js level. This lock is
// purely a client-side reveal gate.
// LockScreen + BroadcastBanner moved to screens.jsx. The two helpers
// Shell still uses from the biometric-lock module are re-imported at
// the top of this file (BIOMETRIC_IDLE_LOCK_MIN, readUnlockedAt).

function Shell({ user, onLogout, refreshUser }) {
  const [tab, setTab] = useState("dashboard");
  const [prevTab, setPrevTab] = useState("dashboard");
  const [darkMode, setDarkModeLocal] = useState(!!user?.dark_mode);
  const [syncing, setSyncing] = useState(false);
  const isDesktop = useIsDesktop();
  // Biometric lock — mobile only, activates on cold start when the
  // user has biometric_lock_enabled + at least one enrolled credential
  // + WebAuthn is supported by the browser. Desktop skips entirely
  // (matches the settings toggle's mobile-only visibility).
  //
  // Fresh mount ALWAYS locks (matches "closed the app, reopening now"
  // expectation). The 5-min idle window only applies to in-session
  // visibility flips — a reload / cold start / PWA restart is treated
  // as a new session and needs re-auth regardless of timing.
  const [locked, setLocked] = useState(() => {
    if (isDesktop || !webauthnSupported()) return false;
    if (!user?.biometric_lock_enabled) return false;
    return true;
  });
  useEffect(() => {
    if (isDesktop || !webauthnSupported() || !user?.biometric_lock_enabled) return;
    // Re-lock when the user comes back to a tab that's been hidden
    // for at least BIOMETRIC_IDLE_LOCK_MIN minutes. Applications get
    // suspended in iOS PWAs, so this is the primary re-lock trigger.
    const onVis = () => {
      if (document.visibilityState !== "visible") return;
      const last = readUnlockedAt();
      if (!last || (Date.now() - last) >= BIOMETRIC_IDLE_LOCK_MIN * 60 * 1000) {
        setLocked(true);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [isDesktop, user?.biometric_lock_enabled]);
  const toast = useToast();
  const { refreshAll, loading, summary, accounts, assets } = useData();
  const theme = darkMode ? DARK : LIGHT;

  // Trigger a Plaid sync from the header. Enqueues a worker job; data
  // appears after the worker completes (~5-30 sec depending on bank).
  const syncBanks = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      await api.syncPlaid();
      toast?.("Sync queued — refreshing in a moment", "success");
      setTimeout(() => refreshAll(), 2000);
    } catch (e) {
      toast?.("Sync failed: " + (e.message || ""), "error");
    } finally {
      // Keep the spinning indicator for a moment so the user sees feedback
      setTimeout(() => setSyncing(false), 1500);
    }
  }, [syncing, refreshAll, toast]);

  // Keep local state in sync if user is refreshed from server
  useEffect(() => { setDarkModeLocal(!!user?.dark_mode); }, [user?.dark_mode]);

  // If the user previously enabled push and permission is still
  // granted, re-POST the current subscription on load so the backend
  // has the freshest endpoint (browsers rotate them). No prompt.
  useEffect(() => { if (user?.id) resurrectPushIfEnabled(); }, [user?.id]);

  // Sync-on-open: trigger a Plaid sync when the app is opened / brought
  // back to focus, guarded to at most once every 30 minutes per browser
  // profile so tab-switching doesn't burn API calls. Only fires when the
  // user actually has ≥ 1 Plaid-linked account — no point enqueueing a
  // sweep for a manual-only user.
  //
  // Plaid billing note (PAYG): /transactions/sync is priced per-connection
  // per-month for most contracts, not per-call, so the 30-minute floor is
  // conservative — but on strict per-call plans it caps to at most 48
  // calls/day. On Growth/Scale committed contracts this is a no-op cost.
  useEffect(() => {
    if (!user?.id) return;
    const hasPlaid = (accounts || []).some(a => !!a.plaidItemId);
    if (!hasPlaid) return;
    const KEY = "coinvane_last_auto_sync";
    const MIN_INTERVAL_MS = 30 * 60 * 1000;
    const shouldSync = () => {
      const last = Number(localStorage.getItem(KEY) || 0);
      return !last || Date.now() - last >= MIN_INTERVAL_MS;
    };
    const maybeSync = async () => {
      if (!shouldSync()) return;
      try {
        localStorage.setItem(KEY, String(Date.now())); // stamp FIRST to defeat races
        await api.syncPlaid();
        setTimeout(() => refreshAll(), 3000);
      } catch { /* silent — header sync button still works */ }
    };
    maybeSync();
    // Also re-check on tab focus (browser was in background for hours).
    const onFocus = () => { maybeSync(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [user?.id, accounts, refreshAll]);

  // Privacy mode — adds a class to <body> so a CSS rule in index.css can
  // blur every element marked .private-amount. Toggle reveals on hover.
  useEffect(() => {
    if (user?.privacy_mode) document.body.classList.add("privacy-on");
    else document.body.classList.remove("privacy-on");
    return () => document.body.classList.remove("privacy-on");
  }, [user?.privacy_mode]);

  // Global keyboard shortcuts (Stage 4a, desktop only).
  //   n         → jump to Transactions and open the new-txn sheet
  //   /         → focus the header search (if the current tab has one)
  //   [ / ]     → prev / next month on the dashboard KPI
  //   Esc       → close any open sheet (framer-motion Sheet listens itself)
  // Skipped when the user is typing in an input/textarea/select so the
  // key press doesn't fight actual data entry.
  useEffect(() => {
    const isEditable = (el) => {
      if (!el) return false;
      const tag = (el.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return true;
      if (el.isContentEditable) return true;
      return false;
    };
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditable(document.activeElement)) return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        setTab("transactions");
        // Broadcast so TransactionsTab can pop its add sheet.
        window.dispatchEvent(new CustomEvent("coinvane:new-txn"));
      } else if (e.key === "/") {
        e.preventDefault();
        const el = document.querySelector('input[type="search"], input[placeholder*="Search"i]');
        if (el) el.focus();
      } else if (e.key === "[" || e.key === "]") {
        window.dispatchEvent(new CustomEvent("coinvane:month-shift", { detail: { dir: e.key === "]" ? 1 : -1 } }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Persist dark mode change to backend so it follows you across devices
  const setDarkMode = useCallback(async (v) => {
    setDarkModeLocal(v); // optimistic
    try {
      await api.updateMe({ dark_mode: v });
      refreshUser?.();
    } catch {
      setDarkModeLocal(!v); // revert on error
      toast?.("Failed to save preference", "error");
    }
  }, [refreshUser, toast]);

  const TAB_ORDER = ["dashboard","accounts","transactions","investments","budgets","goals","notes","settings","admin"];
  const direction = TAB_ORDER.indexOf(tab) - TAB_ORDER.indexOf(prevTab);
  const navigate = (t) => { setPrevTab(tab); setTab(t); };

  const NAV_TABS = [
    { id: "dashboard",    label: "Home",     icon: Home        },
    { id: "transactions", label: "Activity", icon: Receipt     },
    { id: "budgets",      label: "Budgets",  icon: PieChartIcon },
    { id: "goals",        label: "Goals",    icon: Target      },
    { id: "settings",     label: "Settings", icon: Settings    },
  ];
  const ALL_TABS = [
    { id: "dashboard",    label: "Dashboard",    icon: Home        },
    { id: "accounts",     label: "Accounts",     icon: CreditCard  },
    { id: "transactions", label: "Transactions", icon: Receipt     },
    { id: "investments",  label: "Investments",  icon: TrendingUp  },
    { id: "budgets",      label: "Budgets",      icon: PieChartIcon },
    { id: "bills",        label: "Bills",        icon: Calendar    },
    { id: "goals",        label: "Goals",        icon: Target      },
    { id: "notes",        label: "Notes",        icon: FileText    },
    { id: "settings",     label: "Settings",     icon: Settings    },
    // Automations sits below Settings per user spec. Available to every
    // user (per-user rules); mobile shows a "set up on desktop" notice
    // instead of the editor, but rules still fire for mobile users once
    // authored on desktop.
    { id: "automations",  label: "Automations",  icon: Sparkles    },
    // Admin sits AFTER Automations so the dropdown reads
    // Settings → Automations → Admin. Both 'owner' and 'admin' get the
    // Admin tab; the owner has elevated controls inside the panel.
    ...((user.role === "admin" || user.role === "owner") ? [{ id: "admin", label: "Admin", icon: Users }] : []),
  ];
  const TITLES = { dashboard:"Overview", accounts:"Accounts", transactions:"Transactions", investments:"Investments", budgets:"Budgets", bills:"Bills", goals:"Goals", notes:"Notes", automations:"Automations", admin:"Admin", settings:"Settings" };
  const mainTabs = ALL_TABS.slice(0, 7);
  const moreTabs = ALL_TABS.slice(7);
  const net = Number(summary?.netWorth || 0);

  return (
    <div className={`min-h-screen ${theme.bg} ${theme.text} font-sans transition-colors`}
      style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif' }}>

      {/* Biometric lock overlays the entire app when active. Renders
          at the very top of Shell so nothing behind it can be tapped.
          Signing out from the lock screen falls back to the standard
          logout flow (drops the JWT + shows Google sign-in). */}
      {locked && (
        <LockScreen theme={theme} darkMode={darkMode}
          userEmail={user?.email}
          onUnlocked={() => setLocked(false)}
          onLogout={onLogout} />
      )}

      {/* ── Desktop nav ── */}
      <nav className={`hidden lg:block ${theme.surface} border-b ${theme.border} sticky top-0 z-20`}>
        <div className="px-6 py-3 flex items-center justify-between max-w-screen-2xl mx-auto">
          <div className="flex items-center gap-8">
            <button onClick={() => navigate("dashboard")} className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-violet-500 flex items-center justify-center">
                <DollarSign className="w-5 h-5 text-white" />
              </div>
              <span className="font-bold text-lg">Coinvane</span>
            </button>
            <div className="flex items-center gap-1">
              {mainTabs.map(t => (
                <button key={t.id} onClick={() => navigate(t.id)}
                  className={`relative flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition ${tab === t.id ? (darkMode ? "text-violet-400" : "text-violet-700") : `${theme.textMuted} ${theme.hover}`}`}>
                  {tab === t.id && (
                    <motion.div layoutId="desktopTabBg"
                      className={`absolute inset-0 rounded-lg ${darkMode ? "bg-violet-500/15" : "bg-violet-50"}`}
                      transition={{ type: "spring", damping: 25, stiffness: 300 }} />
                  )}
                  <t.icon className="w-4 h-4 relative" />
                  <span className="relative">{t.label}</span>
                </button>
              ))}
              {moreTabs.length > 0 && (
                <MoreMenu tabs={moreTabs} activeTab={tab} setTab={navigate} theme={theme} darkMode={darkMode} />
              )}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <JointContextDropdown theme={theme} darkMode={darkMode} user={user} />
            <IconButton theme={theme} onClick={refreshAll}>
              <RefreshCw className={`w-5 h-5 ${theme.textMuted} ${loading ? "animate-spin" : ""}`} />
            </IconButton>
            <NotificationsBell theme={theme} darkMode={darkMode} />
            <IconButton theme={theme} onClick={onLogout}>
              <LogOut className={`w-5 h-5 ${theme.textMuted}`} />
            </IconButton>
          </div>
        </div>
      </nav>

      {/* ── Mobile sticky frosted nav (iOS style) ── */}
      <div className={`lg:hidden sticky top-0 z-30 backdrop-blur-xl ${darkMode ? "bg-slate-950/70" : "bg-white/70"} border-b ${darkMode ? "border-slate-800/40" : "border-slate-200/50"}`}>
        {/* Dynamic Island spacer — env(safe-area-inset-top) on iPhone 15+ */}
        <div className="safe-pt" style={{ paddingTop: "max(env(safe-area-inset-top), 12px)" }}>
          <div className="px-4 h-14 flex items-center justify-between">
            <button onClick={() => navigate("dashboard")} className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-violet-500 flex items-center justify-center shadow-sm shadow-violet-500/40">
                <DollarSign className="w-4 h-4 text-white" />
              </div>
              <span className="font-bold text-sm">Coinvane</span>
            </button>
            <div className="flex items-center gap-0.5">
              <IconButton theme={theme} onClick={() => navigate("investments")}>
                <TrendingUp className={`w-5 h-5 ${theme.textMuted}`} />
              </IconButton>
              <IconButton theme={theme} onClick={() => navigate("bills")}>
                <Calendar className={`w-5 h-5 ${theme.textMuted}`} />
              </IconButton>
              {user?.plaid_enabled !== false && (
                <IconButton theme={theme} onClick={syncBanks}>
                  <RefreshCw className={`w-5 h-5 ${theme.textMuted} ${syncing ? "animate-spin" : ""}`} />
                </IconButton>
              )}
              <NotificationsBell theme={theme} darkMode={darkMode} />
              <IconButton theme={theme} onClick={onLogout}><LogOut className={`w-5 h-5 ${theme.textMuted}`} /></IconButton>
            </div>
          </div>
        </div>
      </div>

      {/* Admin broadcast banner — sits below the top header on both
          desktop and mobile, above all content and above the mobile
          large-title. Renders nothing when no active broadcasts. */}
      <BroadcastBanner theme={theme} darkMode={darkMode} />

      {/* ── Mobile large iOS-style title (scrolls with content) ── */}
      <div className="lg:hidden px-4 pt-4 pb-1">
        <AnimatePresence mode="wait">
          <motion.h1 key={tab} initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }}
            exit={{ y: -16, opacity: 0 }} transition={{ duration: 0.22 }}
            className="text-[32px] leading-none font-bold tracking-tight">
            {TITLES[tab]}
          </motion.h1>
        </AnimatePresence>
      </div>

      {/* ── Body ── */}
      <div className="flex max-w-screen-2xl mx-auto">

        {/* ── Sidebar ── */}
        <aside className={`hidden lg:flex flex-col w-72 p-4 border-r ${theme.border} ${theme.surface} min-h-[calc(100vh-57px)] sticky top-[57px]`}>
          <div className="mb-6 p-2 rounded-xl cursor-default">
            <div className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1`}>Net Worth</div>
            <div className="text-2xl font-bold private-amount" tabIndex={0}>
              <AnimatedNumber value={net} format={fmt} />
            </div>
          </div>
          <SidebarGroup type="cash"       label="Cash"         icon={Wallet}      accounts={accounts} theme={theme} />
          <SidebarGroup type="credit"     label="Credit Cards" icon={CreditCard}  accounts={accounts} theme={theme} />
          <SidebarGroup type="investment" label="Investments"  icon={TrendingUp}  accounts={accounts} theme={theme} />
          <SidebarGroup type="loan"       label="Loans"        icon={Building2}   accounts={accounts} theme={theme} />
          <SidebarGroup label="Assets" icon={Car} theme={theme}
            items={(assets || []).map(a => ({
              id: a.id, name: a.name,
              // Use the asset kind as the "institution" subtitle so the
              // sidebar row looks like an account row.
              institution: (ASSET_KINDS.find(k => k.code === a.kind) || {}).label || "Asset",
              balance: Number(a.currentValue) || 0,
            }))} />
          <div className="mt-auto">
            <PlaidLinkButton onSuccess={refreshAll} full />
          </div>
        </aside>

        {/* ── Main ── */}
        <main className="flex-1 min-w-0 pb-[calc(96px+env(safe-area-inset-bottom))] lg:pb-8 overflow-hidden">
          <div className="p-4 sm:p-6">
            {/* Plain-div tab switcher — DELIBERATELY no AnimatePresence.
                Root cause of "delete budget → other tabs blank until F5"
                (confirmed with DOM + React DevTools):
                  1. Delete triggers refreshAll's 14 setState cascade
                  2. That cascade races with the outgoing tab's exit
                     animation and corrupts framer-motion's animation
                     queue for THAT motion.div
                  3. The exit animation reaches its end state
                     (opacity: 0, translateX(28px)) but its
                     onAnimationComplete callback never fires
                  4. mode="wait" AnimatePresence therefore never
                     unmounts the outgoing tab, and never mounts the
                     destination — OverviewTab literally isn't in the
                     component tree until a full reload rebuilds the
                     AnimatePresence subtree
                Removing the tab-switch animation eliminates the
                failure surface entirely. React unmounts + mounts
                instantly on `tab` change. Trade: no horizontal slide
                between tabs. Feels like a normal SPA click. */}
            <div key={tab}>
              {tab === "dashboard"    && <OverviewTab      theme={theme} darkMode={darkMode} onNavigate={navigate} />}
              {tab === "accounts"     && <AccountsTab      theme={theme} darkMode={darkMode} toast={toast} />}
              {tab === "transactions" && <TransactionsTab  theme={theme} darkMode={darkMode} toast={toast} />}
              {tab === "investments"  && <InvestmentsTab   theme={theme} darkMode={darkMode} toast={toast} />}
              {tab === "budgets"      && <BudgetsTab       theme={theme} darkMode={darkMode} toast={toast} />}
              {tab === "bills"        && <BillsTab         theme={theme} darkMode={darkMode} toast={toast} />}
              {tab === "goals"        && <GoalsTab         theme={theme} darkMode={darkMode} toast={toast} />}
              {tab === "notes"        && <NotesTab         theme={theme} darkMode={darkMode} toast={toast} />}
              {tab === "admin"        && <UsersPanel       currentUser={user} theme={theme} darkMode={darkMode} toast={toast} />}
              {tab === "settings"     && <SettingsPanel    user={user} onUpdate={refreshUser} theme={theme} darkMode={darkMode} onToggleDark={setDarkMode} />}
              {tab === "automations"  && <AutomationsPanel theme={theme} darkMode={darkMode} toast={toast} />}
            </div>
          </div>
        </main>
      </div>

      {/* ── Mobile bottom nav (frosted, safe-area aware) ── */}
      <div className={`lg:hidden fixed bottom-0 left-0 right-0 z-40 backdrop-blur-xl ${darkMode ? "bg-slate-950/80" : "bg-white/80"} border-t ${darkMode ? "border-slate-800/50" : "border-slate-200/60"}`}>
        <div className="flex items-stretch px-1">
          {NAV_TABS.map(t => {
            const active = tab === t.id;
            return (
              <motion.button key={t.id} onClick={() => navigate(t.id)} whileTap={{ scale: 0.85 }}
                className="flex-1 flex flex-col items-center justify-center gap-1 pt-2 pb-1.5 relative">
                {active && (
                  <motion.div layoutId="mobileTabDot"
                    className="absolute top-0 w-10 h-[3px] bg-violet-500 rounded-full"
                    transition={{ type: "spring", damping: 30, stiffness: 400 }} />
                )}
                <motion.div animate={{ y: active ? -1 : 0, scale: active ? 1.08 : 1 }}
                  transition={{ type: "spring", damping: 20, stiffness: 300 }}>
                  <t.icon className={`w-[26px] h-[26px] ${active ? "text-violet-500" : theme.textSubtle}`} strokeWidth={active ? 2.4 : 1.9} />
                </motion.div>
                <span className={`text-[10px] font-semibold tracking-wide ${active ? "text-violet-500" : theme.textSubtle}`}>{t.label}</span>
              </motion.button>
            );
          })}
        </div>
        <div className="safe-h-bottom" />
      </div>
    </div>
  );
}

export { Shell };
