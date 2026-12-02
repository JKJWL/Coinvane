// SPDX-License-Identifier: AGPL-3.0-or-later
import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence, Reorder, LayoutGroup } from "framer-motion";
import {
  Home, Receipt, PieChart as PieChartIcon, Target, TrendingUp, FileText,
  Settings, Bell, Search, X, RefreshCw, LogOut, Users,
  Wallet, CreditCard, Building2, DollarSign, ArrowUpRight,
  Repeat, Car, Briefcase,
  ChevronDown, Check, Trash2, Shield, AlertCircle,
  Pin, Calendar, Link2, Mail, CheckCircle2, Plus,
  Pencil, Sparkles, TrendingDown,
  Lock, ChevronRight,
  Image as ImageIcon, Split, Upload, Printer,
} from "lucide-react";
import {
  PieChart, Pie, Cell, ResponsiveContainer, AreaChart, Area,
  XAxis, YAxis, Tooltip,
} from "recharts";
import { usePlaidLink } from "react-plaid-link";
import { useAuth } from "./hooks/useAuth.js";
import { DataProvider, useData } from "./context/DateContext.jsx";
import { api, setToken, setContextUserId, getContextUserId } from "./api/client.js";
import { enablePush, disablePush, resurrectPushIfEnabled, pushSupported, isIosSafariNotInstalled } from "./push.js";
import { enrollBiometric, unlockBiometric, webauthnSupported, biometricMethodName } from "./webauthn.js";
// Pure formatters extracted to utils/format.js — behavior identical,
// imports kept named so call sites don't change.
import {
  fmtCurrency, fmtShort, fmt, stripDedupMarker, kpiRangeToDates,
  getBudgetPeriods, fmtPeriodLabel, fmtCadence, daysBetween,
} from "./utils/format.js";
// Theme palettes (light + dark Tailwind class bags) and the category
// icon + color maps, both extracted verbatim. Icon map imports its
// own Lucide icons so App.jsx can drop the ones it only needed for
// that object.
import { LIGHT, DARK } from "./theme.js";
import { CAT_ICONS, CAT_COLORS } from "./constants/categories.js";
// Five stateless row-adornment pills (Pending / Transfer / Scheduled /
// AutomationError) + the receipt-attached marker icon. All return null
// when their primary flag is falsy so call sites stay un-guarded.
import {
  PendingPill, TransferPill, ScheduledPill,
  ReceiptMarker, AutomationErrorPill,
} from "./components/pills.jsx";
// Low-level UI primitives — pure, context-free, reused across every
// tab. KpiCard depends on AnimatedNumber internally so both ship from
// the same file.
import {
  AnimatedNumber, ProgressBar, IconButton, KpiCard, Toggle,
} from "./components/primitives.jsx";
// Sheet + useIsDesktop — the dual mobile/desktop drawer-or-modal.
// Load-bearing framer-motion patterns preserved per CLAUDE.md.
import { Sheet, useIsDesktop } from "./components/Sheet.jsx";
import { AssetsPanel, AssetFormSheet, AssetDamageSheet, ASSET_KINDS } from "./features/assets.jsx";
// Budgets feature — BudgetsTab + every subcomponent it uses (IncomeTracker,
// CreditTracker, ZeroBudgetSummary, SuggestionChips, BudgetHistoryDropdown,
// BudgetCard). Reorder.Group load-bearing patterns preserved.
import { BudgetsTab } from "./features/budgets.jsx";
// Settings feature — SettingsPanel + UsersPanel + every subcomponent they own
// (incl. MobileBanksSection, ImportPreviewSheet, notification panels, backup/restore,
// biometric lock, joint sharing, credit-in-budgets toggle, PDF export dropdown,
// tax categories, custom reports). Extracted to features/settings.jsx.
import { SettingsPanel, UsersPanel } from "./features/settings.jsx";
// PlaidLinkButton — shared by AccountsTab, AuthScreen, and (via features/settings.jsx)
// MobileBanksSection. Extracted so settings.jsx doesn't need to import from App.jsx.
import { PlaidLinkButton } from "./components/PlaidLinkButton.jsx";
// Transactions feature — TransactionsTab + every sheet it owns (TransferSheet,
// PaystubSheet, PaystubSection, ScheduleSheet, DetailRow, paystub helpers).
import { TransactionsTab } from "./features/transactions.jsx";
// Overview feature — OverviewTab + NetWorthChart + cashflow + spending-by-category
// cards + MobileSpendingPulse + MobileInsights + KpiFullscreenModal.
import { OverviewTab } from "./features/overview.jsx";
// Automations feature - AutomationsPanel + RuleBuilderSheet + ActionAddMenu + ActionParamsEditor + taxonomy consts.
import { AutomationsPanel } from "./features/automations.jsx";
// Bills feature - BillsTab + BillGroup + BillCard + BillFormSheet + defaultBillForm + BILL_CYCLES.
import { BillsTab } from "./features/bills.jsx";
// Goals feature - GoalsTab + GOAL_COLORS palette.
import { GoalsTab } from "./features/goals.jsx";
// Notes feature - NotesTab + NOTE color palettes.
import { NotesTab } from "./features/notes.jsx";
// Chrome / navigation components — top-right notifications bell,
// overflow-tabs MoreMenu, desktop sidebar account groups, KPI card
// period-chip row. All extracted to components/nav.jsx.
import {
  NotificationsBell, MoreMenu, SidebarGroup, KpiPeriodChips,
} from "./components/nav.jsx";
// Global overlays: toast system (Provider + hook) and ConfirmDialog.
// ToastProvider has to wrap the authed tree in App() so every
// descendant useToast() gets the push function (already the case).
import {
  ToastProvider, useToast, ConfirmDialog,
} from "./components/overlays.jsx";
// Top-level screens + header-adornment components (lock screen,
// broadcast banner, context dropdown, Microsoft redirect handler,
// logout + joint-invite landing pages). Two biometric-lock helpers
// are re-exported from the same file because Shell's
// visibility-change effect uses them to decide whether to re-lock.
import {
  LockScreen, BroadcastBanner, JointInviteScreen, JointContextDropdown,
  MsRedirectScreen, LogoutScreen,
  BIOMETRIC_IDLE_LOCK_MIN, readUnlockedAt,
} from "./screens.jsx";

// ToastProvider + useToast + ConfirmDialog all live in
// components/overlays.jsx. Behavior bit-identical. ToastProvider must
// still wrap the whole authed tree in App() (which it already does)
// so every descendant's useToast() call returns the push function.

// Pills + ReceiptMarker extracted to components/pills.jsx — bit-identical
// render output. Behavior across all five is: return null when the primary
// flag is falsy, so call sites can render unconditionally with no outer
// && guard.

// AnimatedNumber, ProgressBar, IconButton, KpiCard, Toggle all live in
// components/primitives.jsx — pure UI helpers with no app-scope
// closures. Behavior bit-identical; import added at the top of the file.

// Sheet + useIsDesktop extracted to components/Sheet.jsx. Load-bearing
// dual mobile/desktop render preserved byte-for-byte (per CLAUDE.md).

// ─── Plaid Link Button ────────────────────────────────────────────────────────
// PlaidLinkButton extracted to components/PlaidLinkButton.jsx.

// ─── Auth Screen ──────────────────────────────────────────────────────────────
function AuthScreen({ onAuth }) {
  const btnRef = useRef(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // Google is now optional (matches MS + one-time-link). Server drives
  // enable/disable via /public-config.googleEnabled; the build-time
  // VITE_GOOGLE_CLIENT_ID is only a fallback client id — the enable
  // decision still comes from the server so an operator flipping
  // GOOGLE_SSO_ENABLED doesn't need a frontend rebuild.
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [googleClientId, setGoogleClientId] = useState(
    import.meta.env.VITE_GOOGLE_CLIENT_ID || null
  );

  // ── Microsoft Sign-In (server-gated by MICROSOFT_CLIENT_ID)
  // MSAL is dynamically imported on first click so users who don't
  // have MS configured don't pay the bundle-size cost. The client id
  // comes from /public-config (source of truth) with a build-time
  // env fallback for people who prefer to bake it into the bundle.
  const [msEnabled, setMsEnabled] = useState(false);
  const [msClientId, setMsClientId] = useState(
    import.meta.env.VITE_MICROSOFT_CLIENT_ID || null
  );
  // Tenant scope from server config: "common" (default), "consumers",
  // "organizations", or a specific tenant GUID. Builds the MSAL
  // authority URL. Cannot be baked at build time — the server is the
  // source of truth so a config change doesn't need a frontend rebuild.
  const [msTenant, setMsTenant] = useState("common");
  // Optional redirect URI override. Falls back to window.location.origin
  // + "/auth" if unset. Build-time env var lets people bake a value in
  // if they don't want to rely on the runtime fetch (e.g. air-gapped).
  const [msRedirectUri, setMsRedirectUri] = useState(
    import.meta.env.VITE_MICROSOFT_REDIRECT_URI || null
  );
  const [msBusy, setMsBusy] = useState(false);

  // ── One-time email sign-in link (server-gated by ONE_TIME_LINK_ENABLED)
  const [otlEnabled, setOtlEnabled] = useState(false);
  const [otlOpen, setOtlOpen] = useState(false);
  const [otlEmail, setOtlEmail] = useState("");
  const [otlSending, setOtlSending] = useState(false);
  const [otlSent, setOtlSent] = useState(false);
  // Handoff-code input (for the "I signed in in Safari but I'm using
  // the installed PWA" cross-context flow — iOS keeps Safari and
  // Home-Screen PWA storage separate).
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffCode, setHandoffCode] = useState("");
  const [handoffBusy, setHandoffBusy] = useState(false);
  // Redeem-token state: when URL hash is #signin?t=<token>, verify and
  // sign in. Runs BEFORE the Google button init so a valid link doesn't
  // briefly flash the sign-in screen.
  const [redeeming, setRedeeming] = useState(() => /^#signin\?t=/.test(window.location.hash));
  // After verify succeeds, we hold the session pending until the user
  // acknowledges (so we can show them the handoff code first, needed
  // for iOS Safari -> Home Screen PWA). Contains { token, user,
  // handoffCode, handoffExpiresMinutes } from the server.
  const [pendingSession, setPendingSession] = useState(null);
  // Am I running as an installed PWA (standalone display mode)?
  // Used to skip the handoff-code screen when there's no other context
  // the user might want to sign into.
  const isStandalone = typeof window !== "undefined"
    && (window.matchMedia?.("(display-mode: standalone)")?.matches
        || window.navigator.standalone === true);

  useEffect(() => {
    api.publicConfig().then(c => {
      setOtlEnabled(!!c.oneTimeLinkEnabled);
      setMsEnabled(!!c.microsoftEnabled);
      setGoogleEnabled(!!c.googleEnabled);
      // Prefer server-provided values; fall back to build-time env
      // vars if the server didn't return one (e.g. older backend).
      if (c.googleClientId) setGoogleClientId(c.googleClientId);
      if (c.microsoftClientId) setMsClientId(c.microsoftClientId);
      if (c.microsoftTenant) setMsTenant(c.microsoftTenant);
      if (c.microsoftRedirectUri) setMsRedirectUri(c.microsoftRedirectUri);
    }).catch(() => { setOtlEnabled(false); setMsEnabled(false); setGoogleEnabled(false); });
  }, []);

  // Guard: onAuth is a fresh object on every render (useAuth doesn't
  // memoize), so we track "already dispatched" via a ref instead of
  // deps to prevent a double-verify (would 410 on the second attempt
  // and clobber the successful first attempt's session with an error).
  const redeemStartedRef = useRef(false);
  useEffect(() => {
    if (!redeeming || redeemStartedRef.current) return;
    redeemStartedRef.current = true;
    const m = /^#signin\?t=(.+)$/.exec(window.location.hash);
    const token = m ? decodeURIComponent(m[1]) : null;
    // Strip the token from the URL immediately so it doesn't linger in
    // browser history or get shared accidentally.
    if (window.history && window.history.replaceState) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    if (!token) { setRedeeming(false); return; }
    (async () => {
      try {
        const res = await onAuth.verifyOneTimeLinkOnly(token);
        // If we're already in the installed PWA (or on desktop where
        // there's only one context), sign in immediately — no reason
        // to make the user acknowledge a handoff code they'll never
        // need. Only iOS-Safari-in-a-browser-tab-with-PWA-installed
        // benefits from the extra step, and we can't reliably detect
        // "PWA installed" from a browser tab, so we default to
        // showing the code + a Continue button for non-standalone.
        if (isStandalone) {
          onAuth.commitSession(res);
        } else {
          setPendingSession(res);
          setRedeeming(false);
        }
      } catch (e) {
        setErr(e.message || "This sign-in link is invalid or has expired.");
        setRedeeming(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redeeming]);

  useEffect(() => {
    // No-op when Google Sign-In is disabled server-side (operator chose
    // Microsoft-only, one-time-link only, or some combination without
    // Google). The button also doesn't render, so there's no visible
    // affordance to init against.
    if (!googleEnabled || !googleClientId) return;

    let cancelled = false;
    let retries = 0;

    const init = () => {
      if (cancelled) return;
      if (!window.google?.accounts?.id) {
        if (retries++ < 50) return setTimeout(init, 100);
        setErr("Could not load Google Sign-In. Check your network/ad-blocker.");
        return;
      }
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: async (response) => {
          if (!response?.credential) return;
          setErr(""); setBusy(true);
          try {
            await onAuth.googleSignIn(response.credential);
          } catch (e) {
            setErr(e.message || "Sign-in failed");
          } finally {
            if (!cancelled) setBusy(false);
          }
        },
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      if (btnRef.current) {
        window.google.accounts.id.renderButton(btnRef.current, {
          theme: "filled_blue", size: "large", text: "continue_with",
          shape: "pill", logo_alignment: "center", width: 280,
        });
      }
    };
    init();
    return () => { cancelled = true; };
  }, [googleEnabled, googleClientId, onAuth]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-violet-900 flex items-center justify-center p-4 safe-pt safe-pb">
      <motion.div
        initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 20, stiffness: 200 }}
        className="bg-white rounded-3xl shadow-2xl w-full max-w-md p-8"
      >
        <div className="flex items-center gap-3 mb-8">
          <div className="w-11 h-11 rounded-xl bg-violet-500 flex items-center justify-center shadow-sm shadow-violet-500/40">
            <DollarSign className="w-6 h-6 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Coinvane</h1>
            <p className="text-sm text-slate-500">Self-hosted personal finance</p>
          </div>
        </div>

        <div className="space-y-5">
          {redeeming ? (
            <div className="flex flex-col items-center gap-3 py-4">
              <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1, ease: "linear" }}
                className="w-6 h-6 rounded-full border-2 border-slate-200 border-t-violet-500" />
              <div className="text-sm text-slate-600">Verifying your one-time link…</div>
            </div>
          ) : pendingSession ? (
            <div className="space-y-4">
              <div>
                <div className="text-lg font-semibold text-slate-900">Welcome back, {pendingSession.user?.name || "there"}!</div>
                <div className="text-sm text-slate-600 mt-1">Choose how to continue.</div>
              </div>
              <button type="button"
                onClick={() => onAuth.commitSession(pendingSession)}
                className="w-full py-3 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600">
                Continue in this browser
              </button>
              <div className="border-t border-slate-100 pt-4">
                <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Or: sign in in the installed app
                </div>
                <div className="text-xs text-slate-500 mt-1 leading-relaxed">
                  Open Coinvane from your home screen and enter this code on the sign-in page.
                  Code expires in {pendingSession.handoffExpiresMinutes} minutes.
                </div>
                <div className="mt-3 p-4 bg-slate-50 border border-slate-200 rounded-xl text-center">
                  <div className="text-2xl font-mono font-bold tracking-[0.2em] text-slate-900 select-all">
                    {pendingSession.handoffCode}
                  </div>
                </div>
                <button type="button"
                  onClick={() => {
                    if (navigator.clipboard) {
                      navigator.clipboard.writeText(pendingSession.handoffCode).catch(() => {});
                    }
                  }}
                  className="mt-2 w-full py-2 rounded-xl text-xs font-medium text-slate-600 hover:bg-slate-50">
                  Copy code
                </button>
              </div>
            </div>
          ) : (<>
          <p className="text-sm text-slate-600 text-center">
            Choose how to sign in.
          </p>
          {/* Google Sign-In button — rendered only when the server says
              Google is enabled (googleEnabled). When Google is disabled
              the container disappears entirely so the layout collapses
              cleanly to just Microsoft / one-time-link. */}
          {(googleEnabled || busy || msBusy) && (
            <div className="flex justify-center min-h-[44px] items-center">
              {(busy || msBusy) ? (
                <div className="flex items-center gap-2 text-sm text-slate-500">
                  <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1, ease: "linear" }}
                    className="w-4 h-4 rounded-full border-2 border-slate-200 border-t-violet-500" />
                  Signing you in…
                </div>
              ) : (
                googleEnabled && <div ref={btnRef} />
              )}
            </div>
          )}

          {/* Microsoft Sign-In. Sits between Google and the one-time
              link, per the login-page ordering the operator chose. Only
              renders when the server says a client id is configured
              (msEnabled). MSAL itself is dynamically imported on first
              click so the ~90KB library doesn't inflate the initial
              bundle for users who never touch this button. */}
          {msEnabled && !busy && !msBusy && (
            <button type="button"
              onClick={async () => {
                if (!msClientId) {
                  setErr("Microsoft Sign-In is misconfigured — no client id available.");
                  return;
                }
                setErr(""); setMsBusy(true);
                try {
                  const { PublicClientApplication } = await import("@azure/msal-browser");
                  const msal = new PublicClientApplication({
                    auth: {
                      clientId: msClientId,
                      // Authority = login.microsoftonline.com/<tenant>.
                      // Server-driven so the operator can flip between
                      // common / consumers / organizations / <guid>
                      // without a frontend rebuild. Backend enforces
                      // the same policy on the returned token.
                      authority: `https://login.microsoftonline.com/${msTenant || "common"}`,
                      // Redirect URI must be one of the SPA redirect URIs
                      // registered on the Entra app. Defaults to the
                      // current origin + "/auth"; MICROSOFT_REDIRECT_URI
                      // (server env) overrides if the operator needs to
                      // pin a specific domain.
                      redirectUri: msRedirectUri || (window.location.origin + "/auth"),
                      // See MsRedirectScreen for the rationale. Must
                      // match byte-for-byte across both configs so the
                      // localStorage state MSAL wrote before redirect
                      // is honoured on the way back.
                      navigateToLoginRequestUrl: false,
                    },
                    cache: {
                      // localStorage so a page reload doesn't lose the
                      // MSAL context. Our own session lives in localStorage
                      // too (coinvane_token) so this matches the trust model.
                      cacheLocation: "localStorage",
                    },
                  });
                  await msal.initialize();
                  // Full-page redirect (NOT popup). Modern browsers
                  // block MSAL's window.closed polling across the COOP
                  // boundary between our origin and login.microsoftonline.com
                  // (Microsoft doesn't set a matching Cross-Origin-Opener-
                  // Policy on its login pages, so popup handoff fails
                  // silently). Redirect flow bypasses the popup entirely —
                  // browser navigates to MS, then back to /auth where
                  // MsRedirectScreen catches the response.
                  await msal.loginRedirect({
                    scopes: ["openid", "profile", "email"],
                    prompt: "select_account",
                  });
                  // loginRedirect never returns — the browser navigates
                  // away. Nothing else runs.
                } catch (e) {
                  // eslint-disable-next-line no-console
                  console.error("[MS Sign-In] failure:", e);
                  const msg = e?.errorCode
                    ? `${e.errorCode}: ${e.errorMessage || e.message || "sign-in failed"}`
                    : (e?.message || "Microsoft sign-in failed");
                  setErr(msg);
                  setMsBusy(false);
                }
              }}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-full border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 hover:border-violet-300 transition">
              {/* Microsoft's 4-square glyph — inline SVG, no external asset */}
              <svg viewBox="0 0 21 21" className="w-4 h-4" aria-hidden="true">
                <rect x="1"  y="1"  width="9" height="9" fill="#F25022"/>
                <rect x="11" y="1"  width="9" height="9" fill="#7FBA00"/>
                <rect x="1"  y="11" width="9" height="9" fill="#00A4EF"/>
                <rect x="11" y="11" width="9" height="9" fill="#FFB900"/>
              </svg>
              Continue with Microsoft
            </button>
          )}

          {/* One-time email sign-in link. Rendered only when the server
              says the feature is on (ONE_TIME_LINK_ENABLED + email
              subsystem enabled). Silent success on request means the
              button always says "Check your email" — anti-enumeration. */}
          {otlEnabled && (
            <div className="border-t border-slate-100 pt-4">
              {!otlOpen && !otlSent && (
                <button type="button" onClick={() => setOtlOpen(true)}
                  className="w-full py-2.5 rounded-full border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 hover:border-violet-300 transition">
                  Sign in with a one-time link
                </button>
              )}
              {otlOpen && !otlSent && (
                <form className="space-y-2" onSubmit={async (e) => {
                  e.preventDefault();
                  if (otlSending) return;
                  const email = otlEmail.trim().toLowerCase();
                  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                    setErr("Enter a valid email address"); return;
                  }
                  setErr(""); setOtlSending(true);
                  try {
                    await api.requestOneTimeLink(email);
                    setOtlSent(true);
                  } catch (e2) {
                    setErr(e2.message || "Could not send link");
                  } finally { setOtlSending(false); }
                }}>
                  <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Email address</label>
                  <input type="email" required value={otlEmail}
                    onChange={e => setOtlEmail(e.target.value)}
                    placeholder="you@example.com" autoComplete="email"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:border-violet-500" />
                  <div className="flex gap-2 pt-1">
                    <button type="button" onClick={() => { setOtlOpen(false); setOtlEmail(""); setErr(""); }}
                      className="flex-1 py-2 rounded-xl text-sm text-slate-500 hover:bg-slate-50">Cancel</button>
                    <button type="submit" disabled={otlSending}
                      className="flex-1 py-2 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
                      {otlSending ? "Sending…" : "Send link"}
                    </button>
                  </div>
                </form>
              )}
              {otlSent && (
                <div className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-xl p-3 space-y-1">
                  <div className="font-semibold">Check your email</div>
                  <div className="text-xs text-emerald-800">
                    If <span className="font-mono">{otlEmail}</span> is authorized, we sent a sign-in link to that address. It expires in 15 minutes.
                  </div>
                  <div className="flex items-center gap-3 pt-1">
                    <button type="button"
                      onClick={() => { setOtlSent(false); setOtlOpen(false); setOtlEmail(""); }}
                      className="text-xs text-emerald-700 underline hover:no-underline">
                      Use a different email
                    </button>
                    <span className="text-emerald-300">·</span>
                    <button type="button"
                      onClick={() => { setOtlSent(false); setOtlOpen(false); setOtlEmail(""); setHandoffOpen(true); }}
                      className="text-xs text-emerald-700 underline hover:no-underline">
                      Have a one-time code?
                    </button>
                  </div>
                </div>
              )}

              {/* Handoff-code input — visible always so the installed
                  PWA on iOS (where a Safari-tab sign-in doesn't share
                  storage) can pick up the session. Small link by
                  default; expands to a code input on click. */}
              {!otlOpen && !otlSent && !handoffOpen && (
                <button type="button"
                  onClick={() => setHandoffOpen(true)}
                  className="w-full mt-2 text-xs text-slate-500 hover:text-violet-600 hover:underline">
                  Have a sign-in code from another tab?
                </button>
              )}
              {handoffOpen && (
                <form className="space-y-2 mt-2" onSubmit={async (e) => {
                  e.preventDefault();
                  if (handoffBusy) return;
                  const code = handoffCode.trim().toUpperCase().replace(/\s+/g, "");
                  if (code.length !== 8 || !/^[A-Z0-9]+$/.test(code)) {
                    setErr("Enter the 8-character sign-in code");
                    return;
                  }
                  setErr(""); setHandoffBusy(true);
                  try {
                    await onAuth.handoffCodeSignIn(code);
                    // Success — App re-renders into authed shell.
                  } catch (e2) {
                    setErr(e2.message || "Invalid or expired code");
                  } finally { setHandoffBusy(false); }
                }}>
                  <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Sign-in code</label>
                  <input type="text" required value={handoffCode}
                    onChange={e => setHandoffCode(e.target.value.toUpperCase())}
                    placeholder="XXXX-XXXX"
                    autoComplete="one-time-code"
                    inputMode="text"
                    maxLength={16}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm font-mono tracking-widest text-center focus:outline-none focus:border-violet-500" />
                  <div className="flex gap-2 pt-1">
                    <button type="button" onClick={() => { setHandoffOpen(false); setHandoffCode(""); setErr(""); }}
                      className="flex-1 py-2 rounded-xl text-sm text-slate-500 hover:bg-slate-50">Cancel</button>
                    <button type="submit" disabled={handoffBusy}
                      className="flex-1 py-2 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
                      {handoffBusy ? "Signing in…" : "Sign in"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
          </>)}

          {err && (
            <div className="text-sm text-rose-700 bg-rose-50 border border-rose-100 p-3 rounded-xl">
              {err}
            </div>
          )}
          <p className="text-[11px] text-slate-400 text-center pt-2 leading-relaxed">
            All logins are used to identify you. No personal data is shared with external login sources.
          </p>
        </div>
      </motion.div>
    </div>
  );
}

// NotificationsBell, MoreMenu, SidebarGroup, KpiPeriodChips all moved
// to components/nav.jsx. The NET_PERIODS constant below is kept here
// because NetWorthChart still uses it; KPI_PERIODS (which was an alias
// for NET_PERIODS) moved into nav.jsx with KpiPeriodChips.

// NET_PERIODS + NetWorthChart + MobileSpendingPulse + MobileInsights +
// CashflowCard + OneOffAdjustmentSheet + SpendingByCategoryCard +
// KpiFullscreenModal + OverviewTab extracted to features/overview.jsx.

// TaxCategoriesPanel extracted to features/settings.jsx.

// ASSET_KINDS + AssetsPanel + AssetDamageSheet + AssetFormSheet +
// defaultAssetForm extracted to features/assets.jsx. Prop signatures
// unchanged. ASSET_KINDS is still imported here for Shell's sidebar
// group label.

// CustomReportsPanel extracted to features/settings.jsx.

// ─── Reconciliation Sheet ─────────────────────────────────────────────────────
// Quicken-style statement match. Two-phase flow:
//   1. User enters statement date + ending balance → we open a draft
//   2. User ticks off transactions until "difference" hits zero, then finalizes
// Finalized reconciliations are immutable and stamp reconciliation_id on
// every cleared transaction so a future reconciliation can't re-tick them.
function ReconcileSheet({ open, onClose, account, theme, darkMode, toast, onFinalize }) {
  const [phase, setPhase] = useState("start"); // "start" | "draft" | "locked"
  const [statementDate, setStatementDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [endingBalance, setEndingBalance] = useState("");
  const [rec, setRec] = useState(null);
  const [saving, setSaving] = useState(false);
  const [finalizing, setFinalizing] = useState(false);

  // Reset on open/close
  useEffect(() => {
    if (!open) {
      setPhase("start"); setRec(null);
      setEndingBalance(""); setStatementDate(new Date().toISOString().slice(0, 10));
    }
  }, [open]);

  const loadDraft = useCallback(async (id) => {
    try { const data = await api.getReconciliation(id); setRec(data); }
    catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  }, [toast]);

  const startPass = async (e) => {
    e.preventDefault();
    if (!account?.id) return;
    const bal = Number(endingBalance);
    if (!Number.isFinite(bal)) { toast?.("Enter a valid ending balance", "error"); return; }
    setSaving(true);
    try {
      const { id } = await api.startReconciliation({
        account_id: account.id,
        statement_date: statementDate,
        statement_ending_balance: bal,
      });
      await loadDraft(id);
      setPhase("draft");
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };

  const toggleTxn = async (txn) => {
    if (!rec) return;
    try {
      await api.toggleReconciliationTxn(rec.id, txn.id, !txn.cleared);
      await loadDraft(rec.id);
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const finalize = async () => {
    if (!rec) return;
    setFinalizing(true);
    try {
      await api.finalizeReconciliation(rec.id);
      toast?.("Reconciled and locked", "success");
      setPhase("locked");
      onFinalize?.();
      onClose();
    } catch (e) {
      toast?.(e.message || "Not balanced yet", "error");
    } finally { setFinalizing(false); }
  };

  const cancelDraft = async () => {
    if (!rec) { onClose(); return; }
    if (!window.confirm("Discard this reconciliation? Any cleared checkmarks will be cleared.")) return;
    try { await api.deleteReconciliation(rec.id); }
    catch (e) { toast?.("Failed to discard: " + (e.message || ""), "error"); }
    onClose();
  };

  const inputCls = `w-full px-3 py-2.5 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  const diffZero = rec && Math.abs(Number(rec.difference)) < 0.005;

  return (
    <Sheet open={open} onClose={onClose} title={account ? `Reconcile — ${account.name}` : "Reconcile"} theme={theme}>
      {phase === "start" && (
        <form onSubmit={startPass} className="space-y-3">
          <p className={`text-xs ${theme.textSubtle}`}>
            Enter the ending balance from your latest bank / card statement, then tick
            off each transaction that appears on the statement. When the difference
            hits zero, finalize to lock the pass.
          </p>
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Statement date</label>
            <input type="date" value={statementDate}
              onChange={e => setStatementDate(e.target.value)} className={inputCls} required />
          </div>
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Ending balance on statement</label>
            <input type="number" step="0.01" inputMode="decimal" value={endingBalance}
              onChange={e => setEndingBalance(e.target.value)} placeholder="0.00" className={inputCls} required />
          </div>
          <button type="submit" disabled={saving}
            className="w-full py-2.5 rounded-xl bg-violet-500 text-white font-semibold text-sm disabled:opacity-60">
            {saving ? "Starting…" : "Start reconciliation"}
          </button>
        </form>
      )}

      {phase === "draft" && rec && (
        <div className="space-y-3">
          <div className={`rounded-2xl border ${theme.border} p-3 grid grid-cols-3 gap-2 text-center`}>
            <div>
              <div className={`text-[10px] ${theme.textSubtle} uppercase tracking-wider`}>Statement</div>
              <div className="text-sm font-semibold">{fmt(rec.statementEndingBalance)}</div>
            </div>
            <div>
              <div className={`text-[10px] ${theme.textSubtle} uppercase tracking-wider`}>Cleared</div>
              <div className="text-sm font-semibold">{fmt(Number(rec.startingBalance) + Number(rec.clearedTotal))}</div>
            </div>
            <div>
              <div className={`text-[10px] ${theme.textSubtle} uppercase tracking-wider`}>Difference</div>
              <div className={`text-sm font-bold ${diffZero ? "text-emerald-500" : "text-rose-500"}`}>
                {rec.difference >= 0 ? "+" : "−"}{fmt(Math.abs(rec.difference))}
              </div>
            </div>
          </div>

          <div className={`rounded-2xl border ${theme.border} max-h-96 overflow-y-auto divide-y ${theme.divide}`}>
            {rec.transactions.length === 0 && (
              <div className={`p-6 text-center text-xs ${theme.textSubtle}`}>
                No unreconciled transactions on or before {rec.statementDate}.
              </div>
            )}
            {rec.transactions.map(t => (
              <button key={t.id} type="button" onClick={() => toggleTxn(t)}
                className={`w-full flex items-center gap-3 p-3 text-left ${theme.hover} transition-colors`}>
                <div className={`w-5 h-5 rounded border-2 flex-shrink-0 flex items-center justify-center ${t.cleared ? "bg-violet-500 border-violet-500" : theme.border}`}>
                  {t.cleared && <Check className="w-3.5 h-3.5 text-white" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium truncate">{t.merchant}</div>
                  <div className={`text-[11px] ${theme.textSubtle}`}>{String(t.date).slice(0, 10)} · {t.category}{t.pending ? " · Pending" : ""}</div>
                </div>
                <div className={`text-sm font-semibold ${Number(t.amount) >= 0 ? "text-emerald-500" : ""}`}>
                  {Number(t.amount) >= 0 ? "+" : "−"}{fmt(Math.abs(Number(t.amount)))}
                </div>
              </button>
            ))}
          </div>

          <div className="flex gap-2">
            <button type="button" onClick={cancelDraft}
              className={`flex-1 py-2.5 rounded-xl border ${theme.border} text-sm font-medium ${theme.textSubtle} hover:text-rose-500`}>
              Discard
            </button>
            <button type="button" onClick={finalize} disabled={!diffZero || finalizing}
              className="flex-1 py-2.5 rounded-xl bg-violet-500 text-white text-sm font-semibold disabled:opacity-40">
              {finalizing ? "Locking…" : diffZero ? "Finalize" : "Not balanced"}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

// ─── Accounts Tab ─────────────────────────────────────────────────────────────
function AccountsTab({ theme, darkMode, toast }) {
  // refreshAll is still needed here for the four Plaid / cascading-
  // delete call sites below. The two clean mutations (create + edit
  // manual account) use narrower refreshers — see per-site comments.
  const {
    accounts, refreshAll,
    refreshAccounts, refreshSummary, refreshAssets,
  } = useData();
  const { user: _accUser } = useAuth();
  const plaidEnabled = !(_accUser && _accUser.plaid_enabled === false);
  const [syncing, setSyncing] = useState(false);
  const [items, setItems] = useState([]);
  const [removingId, setRemovingId] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ name: "", type: "cash", subtype: "", balance: "", institution: "", link_asset_id: "", is_business: false });
  const [adding, setAdding] = useState(false);
  const [reconAccount, setReconAccount] = useState(null);
  const [editingAccount, setEditingAccount] = useState(null);
  const [linkableAssets, setLinkableAssets] = useState([]);

  // Assets available to link when creating a loan account (car, boat, etc.
  // that don't already have a loan attached).
  useEffect(() => {
    if (!showAdd) return;
    api.listAssets()
      .then(list => setLinkableAssets(list.filter(a => !a.loanAccountId)))
      .catch(() => setLinkableAssets([]));
  }, [showAdd]);

  const loadItems = useCallback(async () => {
    try { setItems(await api.listPlaidItems()); } catch {}
  }, []);
  useEffect(() => { loadItems(); }, [loadItems]);

  const sync = async () => {
    setSyncing(true);
    try { await api.syncPlaid(); setTimeout(() => { refreshAll(); loadItems(); }, 2000); toast?.("Accounts synced", "success"); }
    catch { toast?.("Sync failed", "error"); }
    finally { setSyncing(false); }
  };

  const removeItem = async (item) => {
    if (!window.confirm(`Disconnect ${item.institutionName || "this bank"}? Accounts and transactions from it will be removed.`)) return;
    setRemovingId(item.id);
    try {
      await api.deletePlaidItem(item.id);
      toast?.("Bank disconnected", "success");
      await loadItems(); await refreshAll();
    } catch (e) {
      toast?.("Failed to disconnect: " + (e.message || ""), "error");
    } finally { setRemovingId(null); }
  };

  const submitAdd = async (e) => {
    e.preventDefault();
    setAdding(true);
    try {
      await api.createAccount({
        name: addForm.name.trim(),
        type: addForm.type,
        subtype: addForm.subtype.trim() || undefined,
        balance: Number(addForm.balance) || 0,
        institution: addForm.institution.trim() || undefined,
        is_business: !!addForm.is_business,
        link_asset_id: addForm.type === "loan" && addForm.link_asset_id
          ? Number(addForm.link_asset_id) : undefined,
      });
      toast?.("Account added", "success");
      setShowAdd(false);
      setAddForm({ name: "", type: "cash", subtype: "", balance: "", institution: "", link_asset_id: "", is_business: false });
      // Narrow refresh — a brand-new account has no transactions yet.
      // Accounts list changes (new row), net worth changes (balance),
      // and if the form linked a loan-type account to an asset the
      // asset's loanAccountId backref changes too.
      refreshAccounts(); refreshSummary(); refreshAssets();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setAdding(false); }
  };

  const removeAccount = async (acc) => {
    if (acc.plaidItemId) {
      toast?.("Plaid-linked accounts must be disconnected via Connected Banks", "warning");
      return;
    }
    if (!window.confirm(`Delete ${acc.name}? Its transactions will be unlinked.`)) return;
    try { await api.deleteAccount(acc.id); refreshAll(); toast?.("Account deleted", "success"); }
    catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const inputCls = `w-full px-3 py-2.5 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  const typeStyle = {
    cash:       { label: "Cash",       light: "bg-emerald-100 text-emerald-700", dark: "bg-emerald-500/20 text-emerald-400", icon: Wallet      },
    credit:     { label: "Credit",     light: "bg-rose-100 text-rose-700",       dark: "bg-rose-500/20 text-rose-400",       icon: CreditCard  },
    investment: { label: "Investment", light: "bg-sky-100 text-sky-700",         dark: "bg-sky-500/20 text-sky-400",         icon: TrendingUp  },
    loan:       { label: "Loan",       light: "bg-amber-100 text-amber-700",     dark: "bg-amber-500/20 text-amber-400",     icon: Building2   },
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          {plaidEnabled && (
            <motion.button whileTap={{ scale: 0.97 }} onClick={sync} disabled={syncing}
              className={`flex items-center gap-2 px-4 py-2 ${theme.surface} border ${theme.border} rounded-xl text-sm font-medium disabled:opacity-50`}>
              <RefreshCw className={`w-4 h-4 ${syncing ? "animate-spin" : ""}`} /> Sync
            </motion.button>
          )}
          <motion.button whileTap={{ scale: 0.97 }} onClick={() => setShowAdd(true)}
            className={`flex items-center gap-1.5 px-4 py-2 ${theme.surface} border ${theme.border} rounded-xl text-sm font-medium`}>
            <Plus className="w-4 h-4" /> Add Manual
          </motion.button>
        </div>
        <PlaidLinkButton onSuccess={() => { refreshAll(); loadItems(); }} />
      </div>

      {/* Connected banks */}
      {items.length > 0 && (
        <div className={`${theme.surface} rounded-2xl border ${theme.border} overflow-hidden`}>
          <div className={`px-5 py-3.5 border-b ${theme.border} flex items-center justify-between`}>
            <h3 className="font-semibold text-sm">Connected Banks ({items.length})</h3>
          </div>
          <div className={`divide-y ${theme.divide}`}>
            {items.map(item => (
              <div key={item.id} className="flex items-center justify-between px-5 py-3.5">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-emerald-100 dark:bg-emerald-500/20 flex items-center justify-center flex-shrink-0">
                    <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-medium text-sm truncate private-name" tabIndex={0}>{item.institutionName || "Bank"}</div>
                    <div className={`text-xs ${theme.textSubtle}`}>
                      {item.lastSyncAt
                        ? `Last sync ${new Date(item.lastSyncAt).toLocaleString()}`
                        : "Not yet synced"}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => removeItem(item)}
                  disabled={removingId === item.id}
                  className={`text-xs font-medium px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 ${
                    darkMode ? "text-rose-400 hover:bg-rose-500/10" : "text-rose-600 hover:bg-rose-50"
                  }`}
                >
                  {removingId === item.id ? "Removing…" : "Disconnect"}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="grid md:grid-cols-2 gap-4">
        {accounts.map(a => {
          const s = typeStyle[a.type] || typeStyle.cash;
          const AIcon = s.icon;
          return (
            <motion.div key={a.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
              className={`${theme.surface} rounded-2xl border ${theme.border} p-5`}>
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${darkMode ? s.dark : s.light}`}>
                    <AIcon className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="font-semibold text-sm private-name" tabIndex={0}>{a.name}</div>
                    <div className={`text-xs ${theme.textSubtle} private-name`} tabIndex={0}>{a.institution || "Manual"}</div>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <span className={`text-xs px-2 py-1 rounded-full font-medium ${darkMode ? s.dark : s.light}`}>{s.label}</span>
                  {!a.plaidItemId && (
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${darkMode ? "bg-slate-700 text-slate-300" : "bg-slate-100 text-slate-600"}`}>
                      Manual
                    </span>
                  )}
                </div>
              </div>
              <div className={`text-2xl font-bold private-amount ${Number(a.balance) < 0 ? "text-rose-500" : ""}`} tabIndex={0}>
                {fmt(Math.abs(Number(a.balance)))}
              </div>
              <div className="flex items-center justify-between mt-2">
                {a.lastSyncAt ? (
                  <div className={`text-xs ${theme.textSubtle} flex items-center gap-1`}>
                    <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                    Synced {new Date(a.lastSyncAt).toLocaleString()}
                  </div>
                ) : <div />}
                <div className="flex items-center gap-3">
                  {(a.type === "cash" || a.type === "credit") && (
                    <button onClick={() => setReconAccount(a)}
                      className={`text-xs ${theme.textSubtle} hover:text-violet-500 transition-colors`}>
                      Reconcile
                    </button>
                  )}
                  {!a.plaidItemId && (
                    <button onClick={() => setEditingAccount(a)}
                      className={`text-xs ${theme.textSubtle} hover:text-violet-500 transition-colors`}>
                      Edit
                    </button>
                  )}
                  {!a.plaidItemId && (
                    <button onClick={() => removeAccount(a)}
                      className={`text-xs ${theme.textSubtle} hover:text-rose-500 transition-colors`}>
                      Delete
                    </button>
                  )}
                </div>
              </div>
            </motion.div>
          );
        })}
        {accounts.length === 0 && (
          <div className={`md:col-span-2 border-2 border-dashed ${darkMode ? "border-slate-700" : "border-slate-300"} rounded-2xl p-12 text-center`}>
            <Wallet className={`w-12 h-12 ${theme.textSubtle} mx-auto mb-3`} />
            <p className={`${theme.textMuted} mb-4`}>No accounts yet.</p>
            <div className="flex items-center justify-center gap-2">
              <PlaidLinkButton onSuccess={refreshAll} />
              <motion.button whileTap={{ scale: 0.97 }} onClick={() => setShowAdd(true)}
                className={`flex items-center gap-1.5 px-4 py-2.5 ${theme.surface} border ${theme.border} rounded-xl text-sm font-medium`}>
                <Plus className="w-4 h-4" /> Add Manually
              </motion.button>
            </div>
          </div>
        )}
      </div>

      {/* Assets & valuables */}
      {/* Narrow refresh — asset mutations only affect the assets table
          and net worth. No cascade to transactions / budgets / etc. */}
      <AssetsPanel theme={theme} darkMode={darkMode} toast={toast}
        onChange={() => { refreshAssets(); refreshSummary(); }} />

      {/* Add manual account sheet */}
      <Sheet open={showAdd} onClose={() => setShowAdd(false)} title="Add Manual Account" theme={theme}>
        <form onSubmit={submitAdd} className="space-y-3">
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Account Name</label>
            <input required value={addForm.name} onChange={e => setAddForm({ ...addForm, name: e.target.value })}
              placeholder="My Checking" className={inputCls} />
          </div>
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Institution</label>
            <input value={addForm.institution} onChange={e => setAddForm({ ...addForm, institution: e.target.value })}
              placeholder="Bank or institution name" className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Type</label>
              <select value={addForm.type} onChange={e => setAddForm({ ...addForm, type: e.target.value })}
                className={inputCls}>
                <option value="cash">Cash / Checking / Savings</option>
                <option value="credit">Credit Card</option>
                <option value="investment">Investment</option>
                <option value="loan">Loan</option>
              </select>
            </div>
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>
                {addForm.type === "loan" ? "Amount owed" : "Balance"}
              </label>
              <input type="number" step="0.01" min="0" required value={addForm.balance}
                onChange={e => setAddForm({ ...addForm, balance: e.target.value })}
                placeholder="0.00" className={inputCls} />
              {addForm.type === "loan" && (
                <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
                  Enter what you owe as a positive number — stored as a negative behind the scenes so it correctly reduces your net worth.
                </div>
              )}
            </div>
          </div>
          {/* Subtype dropdown appears only when the base type supports one.
              Retirement / HSA / 529 for investments; HELOC for credit;
              property for cash-shaped or investment (owner-occupied /
              rental). Type = loan doesn't get a subtype in this form. */}
          {(addForm.type === "investment" || addForm.type === "credit"
            || addForm.type === "cash") && (
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>
                Subtype (optional)
              </label>
              <select value={addForm.subtype}
                onChange={e => setAddForm({ ...addForm, subtype: e.target.value })} className={inputCls}>
                <option value="">— none —</option>
                {addForm.type === "investment" && (<>
                  <option value="retirement">Retirement (401k / IRA / Roth / SEP / 403b)</option>
                  <option value="hsa">HSA — health savings</option>
                  <option value="529">529 — education savings</option>
                  <option value="property">Real estate / property</option>
                </>)}
                {addForm.type === "credit" && <option value="heloc">HELOC — home equity line of credit</option>}
                {addForm.type === "cash" && <option value="property">Real estate / property</option>}
              </select>
              <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
                Retirement / HSA / 529 carry tax-advantaged treatment; HELOC + property are display + reporting labels.
              </div>
            </div>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!addForm.is_business}
              onChange={e => setAddForm({ ...addForm, is_business: e.target.checked })}
              className="w-4 h-4 accent-violet-500" />
            <span>Business account (Schedule C activity)</span>
          </label>
          {addForm.type === "loan" && (
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>
                Backing asset (optional)
              </label>
              {linkableAssets.length === 0 ? (
                <div className={`text-xs ${theme.textSubtle} px-3 py-2 border ${theme.border} rounded-xl`}>
                  No unlinked assets. Add one under Assets & valuables to pair this loan with a car, boat, or property.
                </div>
              ) : (
                <select value={addForm.link_asset_id}
                  onChange={e => setAddForm({ ...addForm, link_asset_id: e.target.value })} className={inputCls}>
                  <option value="">Don't link</option>
                  {linkableAssets.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.name} · value {fmt(Number(a.currentValue) || 0)}
                    </option>
                  ))}
                </select>
              )}
              <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
                Links the loan to a physical asset so you can see (value − amount owed) at a glance.
              </div>
            </div>
          )}
          <p className={`text-xs ${theme.textSubtle}`}>
            Manual accounts won't auto-sync. Update the balance and add transactions yourself.
          </p>
          <div className="flex gap-2 pt-2">
            <button type="button" onClick={() => setShowAdd(false)}
              className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>
              Cancel
            </button>
            <motion.button whileTap={{ scale: 0.97 }} type="submit" disabled={adding}
              className="flex-1 bg-violet-500 hover:bg-violet-600 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60">
              {adding ? "Adding…" : "Add account"}
            </motion.button>
          </div>
        </form>
      </Sheet>

      <ReconcileSheet open={!!reconAccount} onClose={() => setReconAccount(null)}
        account={reconAccount} theme={theme} darkMode={darkMode} toast={toast}
        onFinalize={refreshAll} />
      <EditAccountSheet open={!!editingAccount} account={editingAccount}
        theme={theme} darkMode={darkMode} toast={toast}
        onClose={() => setEditingAccount(null)}
        // Narrow refresh — edit only changes name/balance/subtype on
        // one account row. No cascading effects on transactions or
        // aggregates (transaction rows don't denormalize the account
        // name; they join at render time via `accounts`).
        onSaved={() => { setEditingAccount(null); refreshAccounts(); refreshSummary(); }} />
    </div>
  );
}

// ─── Edit Account Sheet ──────────────────────────────────────────────────────
// Manual-account fields the user might realistically want to change after
// creation. Plaid-linked accounts are excluded from the edit surface
// (their balance is authoritative from the bank; renaming Plaid rows is
// a separate concern we don't expose here).
function EditAccountSheet({ open, onClose, account, theme, darkMode, toast, onSaved }) {
  const [form, setForm] = useState({ name: "", balance: "", subtype: "", is_business: false });
  const [saving, setSaving] = useState(false);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  useEffect(() => {
    if (!open || !account) return;
    setForm({
      name: account.name || "",
      // Loans store balance as a negative — surface the absolute value
      // in the input so the user edits "amount owed" as a positive.
      // On save the backend puts the sign back on.
      balance: String(account.type === "loan"
        ? Math.abs(Number(account.balance) || 0)
        : (account.balance ?? "")),
      subtype: account.subtype || "",
      is_business: !!account.isBusiness,
    });
  }, [open, account]);
  if (!open || !account) return null;
  const isLoan = account.type === "loan";
  const save = async () => {
    if (!form.name.trim()) { toast?.("Name required", "error"); return; }
    setSaving(true);
    try {
      await api.updateAccount(account.id, {
        name: form.name.trim(),
        balance: form.balance === "" ? undefined : Number(form.balance),
        subtype: form.subtype === "" ? null : form.subtype,
        is_business: form.is_business,
      });
      toast?.("Account updated", "success");
      onSaved?.();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title={`Edit · ${account.name}`} theme={theme}>
      <div className="space-y-3">
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Name</label>
          <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={inputCls} />
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>
            {isLoan ? "Amount owed" : "Balance"}
          </label>
          <input type="number" step="0.01" min={isLoan ? "0" : undefined} value={form.balance}
            onChange={e => setForm({ ...form, balance: e.target.value })} className={inputCls} />
          <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
            {isLoan
              ? "Type what you owe as a positive number. Coinvane flips the sign to negative behind the scenes so it correctly reduces your net worth."
              : "Editing the balance directly is one-shot — it does NOT post a corresponding transaction. Use the transaction list for anything that should show up in history."}
          </div>
        </div>
        {/* Subtype dropdown — same contextual set as the create form. */}
        {(account.type === "investment" || account.type === "credit" || account.type === "cash") && (
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Subtype</label>
            <select value={form.subtype}
              onChange={e => setForm({ ...form, subtype: e.target.value })} className={inputCls}>
              <option value="">— none —</option>
              {account.type === "investment" && (<>
                <option value="retirement">Retirement (401k / IRA / Roth / SEP / 403b)</option>
                <option value="hsa">HSA — health savings</option>
                <option value="529">529 — education savings</option>
                <option value="property">Real estate / property</option>
              </>)}
              {account.type === "credit" && <option value="heloc">HELOC — home equity line of credit</option>}
              {account.type === "cash" && <option value="property">Real estate / property</option>}
            </select>
          </div>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!!form.is_business}
            onChange={e => setForm({ ...form, is_business: e.target.checked })}
            className="w-4 h-4 accent-violet-500" />
          <span>Business account (Schedule C activity)</span>
        </label>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>Cancel</button>
          <button type="button" onClick={save} disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

// ImportPreviewSheet extracted to features/settings.jsx.

// TransferSheet + TransactionsTab + DetailRow + Paystub helpers +
// PaystubSheet + PaystubSection + ScheduleSheet extracted to
// features/transactions.jsx. TransactionsTab is the sole export.

// automations_1 extracted to features/automations.jsx.

// ─── Budgets Tab ──────────────────────────────────────────────────────────────
// Budget-period formatters (getBudgetPeriods / fmtPeriodLabel / fmtCadence)
// were extracted to utils/format.js — behavior is bit-identical. They're
// imported at the top of this file alongside the currency formatters.

// ── Income tracker card (pinned at top, always shown) ───────────────────────
// `readOnly` (true when the user is viewing a past period) disables the
// tap-to-configure action and hides the "tap to change" hint, so period
// settings can't be edited while reviewing history.
// IncomeTracker + CreditTracker + ZeroBudgetSummary + SuggestionChips +
// BudgetHistoryDropdown + BudgetCard extracted to features/budgets.jsx.
// BudgetsTab (the sole consumer) was moved with them.

// BackupExportPanel extracted to features/settings.jsx.

// BackupImportPanel extracted to features/settings.jsx.

// PdfExportDropdown extracted to features/settings.jsx.

// ─── Loans Section (under GoalsTab) ──────────────────────────────────────────
// Sits below the Goals list. Each loan card shows balance, APR, monthly
// payment, and lets the user run an amortization projection with an
// optional extra-payment slider. Amortization math runs client-side.
const LOAN_TYPES = [
  { id: "mortgage",    label: "Mortgage" },
  { id: "auto",        label: "Auto loan" },
  { id: "student",     label: "Student loan" },
  { id: "personal",    label: "Personal" },
  { id: "credit_card", label: "Credit card" },
  { id: "other",       label: "Other" },
];

// Simulate paying off a portfolio of debts under a chosen strategy with
// an optional monthly extra applied to whichever debt is "next" per
// strategy. Snowball rolls each cleared debt's minimum into the next
// target so the pool of "extra" grows over time — that's what makes the
// method work. Cap at 720 months to guard against bad inputs.
//   strategy = "avalanche"  → target = highest APR
//   strategy = "snowball"   → target = smallest balance
// Returns { months, totalInterest, feasible }. feasible=false means at
// least one debt's minimum doesn't cover its interest.
function simulateDebts(loans, strategy, monthlyExtra) {
  const debts = loans
    .map(l => ({
      id: l.id, name: l.name,
      balance: Number(l.current_balance),
      apr: Number(l.apr),
      min: Number(l.monthly_payment),
    }))
    .filter(d => d.balance > 0.005 && d.min > 0);
  if (debts.length === 0) {
    return { months: 0, totalInterest: 0, feasible: true };
  }
  let months = 0;
  let totalInterest = 0;
  const pickTarget = (active) => {
    if (strategy === "avalanche") {
      return active.reduce((a, b) => a.apr >= b.apr ? a : b);
    }
    return active.reduce((a, b) => a.balance <= b.balance ? a : b);
  };
  while (debts.some(d => d.balance > 0.005) && months < 720) {
    // Rolled-in snowball extra = minimums of already-cleared debts.
    const cleared = debts.filter(d => d.balance <= 0.005);
    const active  = debts.filter(d => d.balance > 0.005);
    let extra = Number(monthlyExtra) + cleared.reduce((s, d) => s + d.min, 0);
    const target = pickTarget(active);
    let anyProgress = false;
    for (const d of active) {
      const rate = d.apr / 12 / 100;
      const interest = d.balance * rate;
      totalInterest += interest;
      let pay = d.min;
      if (d === target) pay += extra;
      if (pay < interest + 0.005) {
        // Min doesn't cover interest — bail out as infeasible.
        return { months: Infinity, totalInterest: Infinity, feasible: false };
      }
      const newBal = d.balance + interest - pay;
      if (newBal <= 0.005) {
        extra = Math.max(0, -newBal);
        d.balance = 0;
      } else {
        d.balance = newBal;
      }
      anyProgress = true;
    }
    if (!anyProgress) break;
    months++;
  }
  if (months >= 720 && debts.some(d => d.balance > 0.005)) {
    return { months: Infinity, totalInterest: Infinity, feasible: false };
  }
  return { months, totalInterest, feasible: true };
}

// Given balance, APR, and monthly payment, iterate month-by-month until
// paid off. Returns { months, totalInterest, months_over_term }.
// Caps at 720 (60 years) so a bad payment number can't infinite-loop.
function projectPayoff(balance, apr, monthlyPayment, extra = 0) {
  const r = Number(apr) / 12 / 100;
  const pay = Number(monthlyPayment) + Number(extra);
  if (pay <= 0) return { months: Infinity, totalInterest: Infinity, principalPaid: 0 };
  let bal = Number(balance);
  let months = 0;
  let totalInterest = 0;
  const startBal = bal;
  while (bal > 0 && months < 720) {
    const interest = bal * r;
    // If the payment doesn't even cover the interest, we'll never pay off.
    if (pay <= interest + 0.01) return { months: Infinity, totalInterest: Infinity, principalPaid: 0 };
    totalInterest += interest;
    bal = bal + interest - pay;
    months++;
    if (bal < 0.01) bal = 0;
  }
  return { months, totalInterest, principalPaid: startBal };
}

function LoansSection({ theme, darkMode, toast }) {
  const { accounts, refreshAll } = useData();
  const [loans, setLoans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [strategy, setStrategy] = useState("avalanche"); // "avalanche" | "snowball"

  const load = useCallback(async () => {
    try { setLoans(await api.listLoans()); }
    catch { toast?.("Failed to load loans", "error"); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const activeLoans = loans;
  const totalBalance = activeLoans.reduce((s, l) => s + Number(l.current_balance), 0);
  const totalMonthly = activeLoans.reduce((s, l) => s + Number(l.monthly_payment), 0);

  // Snowball = smallest balance first. Avalanche = highest APR first.
  const orderedLoans = useMemo(() => {
    const sorted = [...activeLoans];
    if (strategy === "avalanche") sorted.sort((a, b) => Number(b.apr) - Number(a.apr));
    else sorted.sort((a, b) => Number(a.current_balance) - Number(b.current_balance));
    return sorted;
  }, [activeLoans, strategy]);

  const removeLoan = async (loan) => {
    if (!window.confirm(`Archive loan "${loan.name}"? Its record will be kept.`)) return;
    try {
      await api.deleteLoan(loan.id);
      toast?.("Loan archived", "success");
      load();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const [payingLoan, setPayingLoan] = useState(null);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-semibold">Debts &amp; loans</h3>
          <p className={`text-xs ${theme.textSubtle}`}>
            Track balance, APR, and payoff projections.
          </p>
        </div>
        <button type="button" onClick={() => { setEditing(null); setShowForm(true); }}
          className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-violet-500 text-white hover:bg-violet-600 flex items-center gap-1">
          <Plus className="w-3.5 h-3.5" /> Add loan
        </button>
      </div>

      {loading ? (
        <div className={`text-sm ${theme.textSubtle}`}>Loading…</div>
      ) : activeLoans.length === 0 ? (
        <div className={`${theme.surface} rounded-2xl border ${theme.border} p-6 text-center`}>
          <TrendingDown className={`w-6 h-6 mx-auto ${theme.textSubtle} mb-1`} />
          <p className={`text-xs ${theme.textSubtle}`}>
            No loans tracked yet.
          </p>
        </div>
      ) : (
        <>
          {activeLoans.length >= 2 && (
            <DebtSimulator loans={activeLoans} strategy={strategy} setStrategy={setStrategy}
              totalBalance={totalBalance} totalMonthly={totalMonthly}
              theme={theme} darkMode={darkMode} />
          )}
          <div className="space-y-2">
            {orderedLoans.map(loan => (
              <LoanCard key={loan.id} loan={loan} theme={theme} darkMode={darkMode}
                onEdit={() => { setEditing(loan); setShowForm(true); }}
                onPayment={() => setPayingLoan(loan)}
                onRemove={() => removeLoan(loan)} />
            ))}
          </div>
        </>
      )}

      <LoanFormSheet
        open={showForm}
        onClose={() => { setShowForm(false); setEditing(null); }}
        editing={editing}
        accounts={accounts}
        theme={theme}
        darkMode={darkMode}
        toast={toast}
        onSaved={() => { setShowForm(false); setEditing(null); load(); }}
      />
      <LoanPaymentSheet open={!!payingLoan} loan={payingLoan}
        accounts={accounts} theme={theme} darkMode={darkMode} toast={toast}
        onClose={() => setPayingLoan(null)}
        onSaved={(resp) => {
          // Optimistically patch the current_balance in local state so
          // the card updates instantly. The follow-up load() will
          // reconcile against whatever else changed.
          if (payingLoan && resp && Number.isFinite(Number(resp.current_balance))) {
            const newBal = Number(resp.current_balance);
            setLoans(prev => prev.map(l =>
              l.id === payingLoan.id ? { ...l, current_balance: newBal } : l
            ));
          }
          setPayingLoan(null);
          load();
          refreshAll?.();
        }} />
    </div>
  );
}

// ─── Loan payment sheet ───────────────────────────────────────────────────────
// Records a payment against a loan record AND, when a source account is
// picked, posts a matching outflow transaction on that account. The
// backend keeps loans + accounts in the two decoupled tables it's had
// since Stage 2; this sheet just gives the user one action to hit both.
function LoanPaymentSheet({ open, onClose, loan, accounts, theme, darkMode, toast, onSaved }) {
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState("");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  useEffect(() => {
    if (!open || !loan) return;
    setAmount(String(loan.monthly_payment || ""));
    setAccountId("");
    setDate(new Date().toISOString().slice(0, 10));
  }, [open, loan]);
  if (!open || !loan) return null;
  // Payment sources: cash / checking style accounts. Credit cards + loans
  // themselves are hidden — you don't pay a loan from another loan.
  const paymentSources = accounts.filter(a => a.type === "cash" || a.type === "credit");
  const save = async () => {
    const n = Number(amount);
    if (!(n > 0)) { toast?.("Enter a positive amount", "error"); return; }
    setSaving(true);
    try {
      const resp = await api.recordLoanPayment(loan.id, n, {
        accountId: accountId ? Number(accountId) : undefined,
        date,
      });
      // The backend returns the new current_balance so the caller can
      // reconcile local state without waiting for the follow-up list
      // refetch. Toast reads the returned number so the user sees the
      // outcome even if the sidebar hasn't caught up yet.
      const newBalance = Number(resp?.current_balance);
      const before = Number(loan.current_balance || 0);
      const reduction = Number.isFinite(newBalance) ? (before - newBalance) : n;
      toast?.(
        Number.isFinite(newBalance)
          ? `Payment of ${fmt(reduction)} recorded — balance now ${fmt(newBalance)}`
          : `Payment of ${fmt(n)} recorded`,
        "success"
      );
      onSaved?.(resp);
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title={`Payment · ${loan.name}`} theme={theme}>
      <div className="space-y-3">
        <div className={`text-xs ${theme.textSubtle}`}>
          Current balance {fmt(Number(loan.current_balance) || 0)} · monthly {fmt(Number(loan.monthly_payment) || 0)}
        </div>
        {!loan.linked_account_id && accounts.some(a => a.type === "loan") && (
          <div className={`text-[11px] rounded-xl p-2 ${darkMode ? "bg-amber-500/10 text-amber-300 border border-amber-500/30" : "bg-amber-50 text-amber-700 border border-amber-200"}`}>
            This loan isn't linked to a loan-type account, so recording a payment won't reduce anything in the Accounts tab. Edit the loan to point it at the matching loan account and future payments will mirror across automatically.
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Amount</label>
            <input type="number" step="0.01" min="0" value={amount}
              onChange={e => setAmount(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Date</label>
            <input type="date" value={date} onChange={e => setDate(e.target.value)} className={inputCls} />
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Paid from (optional)</label>
          <select value={accountId} onChange={e => setAccountId(e.target.value)} className={inputCls}>
            <option value="">— none — just decrement the loan balance</option>
            {paymentSources.map(a => (
              <option key={a.id} value={a.id}>{a.name}{a.institution ? ` · ${a.institution}` : ""}</option>
            ))}
          </select>
          <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
            Picking an account also posts an outflow transaction there so the payment shows on cashflow + budgets.
          </div>
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>Cancel</button>
          <button type="button" onClick={save} disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {saving ? "Recording…" : "Record payment"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

// ─── DebtSimulator (unified payoff planner across all loans) ─────────────
// Shown at the top of LoansSection when the user has 2+ debts. Combines
// every loan into one "throw $X/mo extra at the pile" model. Cascades
// each cleared debt's minimum onto the current target debt (that's the
// snowball/avalanche effect). Renders headline "months saved / interest
// saved" vs. baseline (extra = 0).
function DebtSimulator({ loans, strategy, setStrategy, totalBalance, totalMonthly, theme, darkMode }) {
  const [extra, setExtra] = useState(0);
  const baseline = useMemo(() => simulateDebts(loans, strategy, 0), [loans, strategy]);
  const withExtra = useMemo(() => simulateDebts(loans, strategy, extra), [loans, strategy, extra]);
  const target = useMemo(() => {
    if (loans.length === 0) return null;
    if (strategy === "avalanche") {
      return loans.reduce((a, b) => Number(a.apr) >= Number(b.apr) ? a : b);
    }
    return loans.reduce((a, b) => Number(a.current_balance) <= Number(b.current_balance) ? a : b);
  }, [loans, strategy]);
  const fmtMonths = (m) => {
    if (!Number.isFinite(m)) return "never";
    const y = Math.floor(m / 12); const r = m % 12;
    if (y === 0) return `${r} mo`;
    if (r === 0) return `${y} yr`;
    return `${y} yr ${r} mo`;
  };
  const interestSaved = Number.isFinite(baseline.totalInterest) && Number.isFinite(withExtra.totalInterest)
    ? Math.max(0, baseline.totalInterest - withExtra.totalInterest) : 0;
  const monthsSaved = Number.isFinite(baseline.months) && Number.isFinite(withExtra.months)
    ? Math.max(0, baseline.months - withExtra.months) : 0;
  const maxExtra = Math.max(500, Math.round(totalMonthly * 2));

  return (
    <div className={`${theme.surface} rounded-2xl border ${theme.border} p-4 space-y-3`}>
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <div className="text-sm font-semibold">Debt payoff simulator</div>
          <div className={`text-xs ${theme.textSubtle}`}>
            Balance: <span className="private-amount" tabIndex={0}>{fmt(totalBalance)}</span> ·
            Minimums: <span className="private-amount" tabIndex={0}>{fmt(totalMonthly)}</span>/mo
          </div>
        </div>
        <div className={`flex items-center gap-1 p-0.5 rounded-full ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
          <button onClick={() => setStrategy("avalanche")}
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${strategy === "avalanche" ? "bg-violet-500 text-white" : theme.textMuted}`}>
            Avalanche
          </button>
          <button onClick={() => setStrategy("snowball")}
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${strategy === "snowball" ? "bg-violet-500 text-white" : theme.textMuted}`}>
            Snowball
          </button>
        </div>
      </div>

      <div className={`rounded-xl border ${theme.border} p-3`}>
        <div className="flex items-center justify-between text-xs mb-1.5">
          <span className={theme.textSubtle}>Extra $ / month across all debts</span>
          <span className="private-amount font-semibold" tabIndex={0}>+{fmt(extra)}</span>
        </div>
        <input type="range" min="0" max={maxExtra} step="10"
          value={extra} onChange={e => setExtra(Number(e.target.value))}
          className="w-full accent-violet-500" />
        <div className={`text-[11px] ${theme.textSubtle} mt-1`}>
          {strategy === "avalanche"
            ? "Throw the extra at the highest-APR debt. As each debt clears, its minimum rolls into the next target."
            : "Throw the extra at the smallest-balance debt. As each debt clears, its minimum rolls into the next target."}
          {target && (
            <> Target: <span className="font-semibold text-violet-500">{target.name}</span>.</>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs">
        <div className={`rounded-xl border ${theme.border} p-3`}>
          <div className={theme.textSubtle}>Baseline (min only)</div>
          <div className="font-semibold text-sm">{fmtMonths(baseline.months)}</div>
          <div className={theme.textSubtle}>
            Interest: <span className="private-amount" tabIndex={0}>
              {Number.isFinite(baseline.totalInterest) ? fmt(baseline.totalInterest) : "—"}
            </span>
          </div>
        </div>
        <div className={`rounded-xl border ${theme.border} p-3`}>
          <div className={theme.textSubtle}>With extra + rollover</div>
          <div className={`font-semibold text-sm ${extra > 0 && withExtra.feasible ? "text-emerald-500" : ""}`}>
            {fmtMonths(withExtra.months)}
          </div>
          <div className={theme.textSubtle}>
            Interest: <span className="private-amount" tabIndex={0}>
              {Number.isFinite(withExtra.totalInterest) ? fmt(withExtra.totalInterest) : "—"}
            </span>
          </div>
        </div>
      </div>

      {extra > 0 && withExtra.feasible && (interestSaved > 0 || monthsSaved > 0) && (
        <div className={`text-xs ${theme.textSubtle} pt-1 border-t ${theme.border}`}>
          Saves <span className="private-amount font-semibold text-emerald-500" tabIndex={0}>
            {fmt(interestSaved)}
          </span> in interest and{" "}
          <span className="font-semibold text-emerald-500">
            {monthsSaved} month{monthsSaved === 1 ? "" : "s"}
          </span> off total payoff.
        </div>
      )}
      {(!baseline.feasible || !withExtra.feasible) && (
        <div className="text-xs text-rose-500">
          At least one debt's minimum doesn't cover its monthly interest — payoff isn't reachable at the current inputs.
        </div>
      )}
    </div>
  );
}

function LoanCard({ loan, theme, darkMode, onEdit, onPayment, onRemove }) {
  const [extra, setExtra] = useState(0);
  const base = projectPayoff(loan.current_balance, loan.apr, loan.monthly_payment, 0);
  const withExtra = projectPayoff(loan.current_balance, loan.apr, loan.monthly_payment, extra);
  const paidOffPct = Number(loan.principal) > 0
    ? Math.round(((Number(loan.principal) - Number(loan.current_balance)) / Number(loan.principal)) * 100)
    : 0;
  // PITI = P&I + tax + insurance + PMI + other. Zero when nothing set.
  const eTax   = Number(loan.escrow_tax || 0);
  const eIns   = Number(loan.escrow_insurance || 0);
  const ePmi   = Number(loan.escrow_pmi || 0);
  const eOther = Number(loan.escrow_other || 0);
  const escrowTotal = eTax + eIns + ePmi + eOther;
  const piti = Number(loan.monthly_payment) + escrowTotal;
  const hasEscrow = escrowTotal > 0;
  const fmtMonths = (m) => {
    if (!Number.isFinite(m)) return "never (payment too low)";
    const y = Math.floor(m / 12); const r = m % 12;
    if (y === 0) return `${r} mo`;
    if (r === 0) return `${y} yr`;
    return `${y} yr ${r} mo`;
  };
  return (
    <div className={`${theme.surface} rounded-2xl border ${theme.border} p-4`}>
      <div className="flex items-start justify-between gap-3 mb-2">
        <div className="flex-1 min-w-0">
          <div className="font-semibold text-sm">{loan.name}</div>
          <div className={`text-xs ${theme.textSubtle} mt-0.5`}>
            {(LOAN_TYPES.find(t => t.id === loan.loan_type) || {}).label || "Other"} ·
            {" "}{Number(loan.apr).toFixed(2)}% APR ·
            {" "}<span className="private-amount" tabIndex={0}>{fmt(Number(loan.monthly_payment))}</span>/mo
          </div>
        </div>
        <div className="text-right flex-shrink-0">
          <div className="text-sm font-bold private-amount" tabIndex={0}>{fmt(Number(loan.current_balance))}</div>
          <div className={`text-[10px] ${theme.textSubtle}`}>
            of <span className="private-amount" tabIndex={0}>{fmt(Number(loan.principal))}</span>
          </div>
        </div>
      </div>
      <ProgressBar value={paidOffPct} color="bg-emerald-500" darkMode={darkMode} />
      <div className={`text-[11px] ${theme.textSubtle} mt-1 mb-3`}>{paidOffPct}% paid off</div>

      {/* PITI breakdown — only rendered when the user has entered any
          escrow amounts. Segments render in proportion to $ amount so the
          visual maps 1:1 to the label totals. */}
      {hasEscrow && (
        <div className={`rounded-xl border ${theme.border} p-3 mb-3`}>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className={theme.textSubtle}>Full monthly (PITI)</span>
            <span className="font-semibold private-amount" tabIndex={0}>{fmt(piti)}/mo</span>
          </div>
          <div className={`h-2 rounded-full overflow-hidden flex ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
            {[
              { v: Number(loan.monthly_payment), c: "#8b5cf6", label: "P&I" },
              { v: eTax,   c: "#f59e0b", label: "Tax" },
              { v: eIns,   c: "#0ea5e9", label: "Insurance" },
              { v: ePmi,   c: "#f43f5e", label: "PMI" },
              { v: eOther, c: "#64748b", label: "Other" },
            ].filter(s => s.v > 0).map((s, i) => (
              <div key={i} title={`${s.label}: ${fmt(s.v)}/mo`}
                style={{ width: `${(s.v / piti) * 100}%`, background: s.c }} />
            ))}
          </div>
          <div className={`mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10px] ${theme.textSubtle}`}>
            <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-violet-500" /> P&amp;I <span className="private-amount ml-auto" tabIndex={0}>{fmt(Number(loan.monthly_payment))}</span></div>
            {eTax > 0   && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-500" /> Tax <span className="private-amount ml-auto" tabIndex={0}>{fmt(eTax)}</span></div>}
            {eIns > 0   && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-sky-500" /> Ins <span className="private-amount ml-auto" tabIndex={0}>{fmt(eIns)}</span></div>}
            {ePmi > 0   && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-rose-500" /> PMI <span className="private-amount ml-auto" tabIndex={0}>{fmt(ePmi)}</span></div>}
            {eOther > 0 && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-slate-500" /> Other <span className="private-amount ml-auto" tabIndex={0}>{fmt(eOther)}</span></div>}
          </div>
        </div>
      )}

      <div className={`rounded-xl border ${theme.border} p-3 space-y-2`}>
        <div className="flex items-center justify-between text-xs">
          <div className={theme.textSubtle}>Extra payment</div>
          <div className="private-amount font-semibold" tabIndex={0}>
            +{fmt(extra)}/mo
          </div>
        </div>
        <input type="range" min="0" max={Math.max(500, Math.round(Number(loan.monthly_payment) * 2))} step="10"
          value={extra} onChange={e => setExtra(Number(e.target.value))}
          className="w-full accent-violet-500" />
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <div className={theme.textSubtle}>Payoff (current)</div>
            <div className="font-semibold">{fmtMonths(base.months)}</div>
            <div className={theme.textSubtle}>
              Interest: <span className="private-amount" tabIndex={0}>
                {Number.isFinite(base.totalInterest) ? fmt(base.totalInterest) : "—"}
              </span>
            </div>
          </div>
          <div>
            <div className={theme.textSubtle}>With extra</div>
            <div className={`font-semibold ${extra > 0 ? "text-emerald-500" : ""}`}>
              {fmtMonths(withExtra.months)}
            </div>
            <div className={theme.textSubtle}>
              Interest: <span className="private-amount" tabIndex={0}>
                {Number.isFinite(withExtra.totalInterest) ? fmt(withExtra.totalInterest) : "—"}
              </span>
            </div>
          </div>
        </div>
        {Number.isFinite(base.totalInterest) && Number.isFinite(withExtra.totalInterest) && extra > 0 && (
          <div className={`text-[11px] ${theme.textSubtle} pt-1 border-t ${theme.border}`}>
            Saves <span className="private-amount font-semibold text-emerald-500" tabIndex={0}>
              {fmt(base.totalInterest - withExtra.totalInterest)}
            </span> in interest and{" "}
            <span className="font-semibold text-emerald-500">
              {base.months - withExtra.months} month{base.months - withExtra.months === 1 ? "" : "s"}
            </span> off the term.
          </div>
        )}
      </div>

      <div className="flex gap-1.5 mt-3 flex-wrap">
        <button type="button" onClick={onPayment}
          className="flex-1 min-w-[100px] py-1.5 rounded-lg text-xs font-semibold bg-violet-500 text-white hover:bg-violet-600 flex items-center justify-center gap-1">
          <Check className="w-3 h-3" /> Record payment
        </button>
        <button type="button" onClick={onEdit}
          className={`py-1.5 px-3 rounded-lg text-xs font-semibold border ${theme.border} ${theme.hover} flex items-center gap-1`}>
          <Pencil className="w-3 h-3" /> Edit
        </button>
        <button type="button" onClick={() => api.exportAmortizationPDF(loan.id)}
          className={`py-1.5 px-3 rounded-lg text-xs font-semibold border ${theme.border} ${theme.hover} flex items-center gap-1`}>
          <FileText className="w-3 h-3" /> Amort PDF
        </button>
        <button type="button" onClick={onRemove}
          className={`py-1.5 px-2 rounded-lg text-xs font-semibold border ${theme.border} text-rose-500 hover:bg-rose-500/10`}>
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
}

function LoanFormSheet({ open, onClose, editing, accounts, theme, darkMode, toast, onSaved }) {
  const [form, setForm] = useState(() => defaultLoanForm());
  const [saving, setSaving] = useState(false);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setForm({
        name: editing.name || "",
        loan_type: editing.loan_type || "other",
        principal: String(editing.principal ?? ""),
        current_balance: String(editing.current_balance ?? ""),
        apr: String(editing.apr ?? ""),
        term_months: String(editing.term_months ?? ""),
        monthly_payment: String(editing.monthly_payment ?? ""),
        start_date: editing.start_date?.slice(0, 10) || new Date().toISOString().slice(0, 10),
        linked_account_id: editing.linked_account_id || "",
        notes: editing.notes || "",
        escrow_tax: String(editing.escrow_tax ?? ""),
        escrow_insurance: String(editing.escrow_insurance ?? ""),
        escrow_pmi: String(editing.escrow_pmi ?? ""),
        escrow_other: String(editing.escrow_other ?? ""),
      });
    } else {
      setForm(defaultLoanForm());
    }
  }, [open, editing]);

  const save = async () => {
    if (!form.name.trim() || !form.principal || !form.current_balance) {
      toast?.("Name, principal, and current balance are required", "error");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        ...form,
        principal: Number(form.principal),
        current_balance: Number(form.current_balance),
        apr: Number(form.apr) || 0,
        term_months: Number(form.term_months) || 0,
        monthly_payment: Number(form.monthly_payment) || 0,
        linked_account_id: form.linked_account_id || null,
        escrow_tax:       Number(form.escrow_tax) || 0,
        escrow_insurance: Number(form.escrow_insurance) || 0,
        escrow_pmi:       Number(form.escrow_pmi) || 0,
        escrow_other:     Number(form.escrow_other) || 0,
      };
      if (editing) {
        await api.updateLoan(editing.id, payload);
        toast?.("Loan updated", "success");
      } else {
        await api.createLoan(payload);
        toast?.("Loan created", "success");
      }
      onSaved();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setSaving(false); }
  };

  return (
    <Sheet open={open} onClose={onClose} title={editing ? "Edit loan" : "Add loan"} theme={theme}>
      <div className="space-y-3">
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Name</label>
          <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })}
            placeholder="e.g. Mortgage, Car loan" className={inputCls} />
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Type</label>
          <select value={form.loan_type} onChange={e => setForm({ ...form, loan_type: e.target.value })} className={inputCls}>
            {LOAN_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Original principal</label>
            <input type="number" step="0.01" value={form.principal}
              onChange={e => setForm({ ...form, principal: e.target.value })}
              className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Current balance</label>
            <input type="number" step="0.01" value={form.current_balance}
              onChange={e => setForm({ ...form, current_balance: e.target.value })}
              className={inputCls} />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>APR %</label>
            <input type="number" step="0.01" value={form.apr}
              onChange={e => setForm({ ...form, apr: e.target.value })}
              className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Term (months)</label>
            <input type="number" value={form.term_months}
              onChange={e => setForm({ ...form, term_months: e.target.value })}
              className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Monthly pmt</label>
            <input type="number" step="0.01" value={form.monthly_payment}
              onChange={e => setForm({ ...form, monthly_payment: e.target.value })}
              className={inputCls} />
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Start date</label>
          <input type="date" value={form.start_date}
            onChange={e => setForm({ ...form, start_date: e.target.value })}
            className={inputCls} />
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>
            Linked loan account (optional)
          </label>
          <select value={form.linked_account_id} onChange={e => setForm({ ...form, linked_account_id: e.target.value })} className={inputCls}>
            <option value="">Not linked</option>
            {accounts.filter(a => a.type === "loan").map(a => (
              <option key={a.id} value={a.id}>{a.name}{a.institution ? ` · ${a.institution}` : ""}</option>
            ))}
          </select>
          <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
            Point this at the loan account in your Accounts tab that mirrors this debt. Recording a payment on this tracker will then also reduce that account's balance automatically.
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Notes</label>
          <textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}
            rows={2} className={inputCls} />
        </div>

        {/* Escrow breakdown — mortgage-specific but not gated so the user
            can still track PMI on non-conventional loans if they want to. */}
        <details className={`rounded-2xl border ${theme.border}`} open={form.loan_type === "mortgage"}>
          <summary className={`px-3 py-2 text-xs font-semibold ${theme.textSubtle} cursor-pointer select-none`}>
            Escrow breakdown (monthly, on top of P&amp;I)
          </summary>
          <div className="grid grid-cols-2 gap-3 p-3">
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Property tax</label>
              <input type="number" step="0.01" value={form.escrow_tax}
                onChange={e => setForm({ ...form, escrow_tax: e.target.value })}
                placeholder="0.00" className={inputCls} />
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Homeowners insurance</label>
              <input type="number" step="0.01" value={form.escrow_insurance}
                onChange={e => setForm({ ...form, escrow_insurance: e.target.value })}
                placeholder="0.00" className={inputCls} />
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>PMI</label>
              <input type="number" step="0.01" value={form.escrow_pmi}
                onChange={e => setForm({ ...form, escrow_pmi: e.target.value })}
                placeholder="0.00" className={inputCls} />
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Other (HOA, etc.)</label>
              <input type="number" step="0.01" value={form.escrow_other}
                onChange={e => setForm({ ...form, escrow_other: e.target.value })}
                placeholder="0.00" className={inputCls} />
            </div>
          </div>
        </details>

        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>
            Cancel
          </button>
          <button type="button" onClick={save} disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {saving ? "Saving…" : editing ? "Save changes" : "Create loan"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function defaultLoanForm() {
  return {
    name: "", loan_type: "other",
    principal: "", current_balance: "",
    apr: "", term_months: "", monthly_payment: "",
    start_date: new Date().toISOString().slice(0, 10),
    linked_account_id: "", notes: "",
    escrow_tax: "", escrow_insurance: "", escrow_pmi: "", escrow_other: "",
  };
}

// bills extracted to features/bills.jsx.

// BudgetsTab extracted to features/budgets.jsx along with every
// subcomponent it uses. Reorder.Group load-bearing patterns
// preserved byte-for-byte per CLAUDE.md.

// goals extracted to features/goals.jsx.

// ─── Investments Tab ──────────────────────────────────────────────────────────
function InvestmentsTab({ theme, darkMode, toast }) {
  const { holdings, investSummary } = useData();
  const [expanded, setExpanded] = useState(null); // securityId of expanded row
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <KpiCard label="Total Value"    value={investSummary?.total || 0} icon={Briefcase}  color="sky"     theme={theme} darkMode={darkMode} onClick={() => {}} />
        <KpiCard label="Total Gain/Loss" value={investSummary?.gain || 0} icon={TrendingUp}  color="emerald" theme={theme} darkMode={darkMode} onClick={() => {}} />
        <KpiCard label="Realized YTD"  value={investSummary?.realizedYTD || 0} icon={DollarSign} color="violet" theme={theme} darkMode={darkMode} onClick={() => {}} />
        <KpiCard label="Holdings"       value={holdings.length}           icon={Target}      color="amber"   theme={theme} darkMode={darkMode} format={n => Math.round(n).toString()} onClick={() => {}} />
      </div>
      <div className={`${theme.surface} rounded-2xl border ${theme.border} overflow-hidden`}>
        <div className={`px-5 py-4 border-b ${theme.border} flex items-center justify-between`}>
          <h3 className="font-semibold">Holdings</h3>
          <div className={`text-xs ${theme.textSubtle}`}>Tap a holding to see lots + realized gains.</div>
        </div>
        {holdings.length === 0 ? (
          <div className={`px-5 py-12 text-center text-sm ${theme.textSubtle}`}>
            No holdings — connect a brokerage account via Plaid.
          </div>
        ) : holdings.map((h, i) => {
          // Backend now returns `gain` + `basisKnown` with the per-share
          // vs total cost-basis heuristic already applied, and falls back
          // to manual-lot basis when Plaid didn't report one. Show "—"
          // instead of a misleading number when nothing's known.
          const gain = Number(h.gain) || 0;
          const basisKnown = h.basisKnown !== false;
          const isOpen = expanded === h.securityId;
          return (
            <div key={h.id} className={`${i < holdings.length - 1 ? `border-b ${theme.border}` : ""}`}>
              <button type="button" onClick={() => setExpanded(isOpen ? null : h.securityId)}
                className={`w-full flex items-center justify-between px-5 py-3.5 ${theme.hover} transition-colors text-left`}>
                <div className="flex items-center gap-2">
                  <ChevronRight className={`w-3.5 h-3.5 transition-transform ${isOpen ? "rotate-90" : ""} ${theme.textSubtle}`} />
                  <div>
                    <div className="font-semibold text-sm">{h.ticker || "—"}</div>
                    <div className={`text-xs ${theme.textSubtle}`}>{h.securityName}</div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-semibold text-sm private-amount" tabIndex={0}>{fmt(h.value)}</div>
                  {basisKnown ? (
                    <div className={`text-xs private-amount ${gain >= 0 ? "text-emerald-500" : "text-rose-500"}`} tabIndex={0}>
                      {gain >= 0 ? "+" : ""}{fmt(gain)}
                    </div>
                  ) : (
                    <div className={`text-xs ${theme.textSubtle}`} title="Cost basis not reported by your brokerage. Add a manual lot to track gain/loss.">
                      basis —
                    </div>
                  )}
                </div>
              </button>
              <AnimatePresence initial={false}>
                {isOpen && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    className={`border-t ${theme.border} overflow-hidden`}>
                    <LotsPanel securityId={h.securityId} accountId={h.accountId}
                      theme={theme} darkMode={darkMode} toast={toast} />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── LotsPanel (per-security cost basis + realized gains) ────────────────────
// Shown when a holding row is expanded. Lists open lots (add / dispose /
// delete) and realized disposals. Wash sales flagged rose. Numbers are
// display-only — no reconciliation with Plaid's cost_basis; the user
// entering their own lots is authoritative.
function LotsPanel({ securityId, accountId, theme, darkMode, toast }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [disposing, setDisposing] = useState(null); // lot object
  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await api.getSecurityLots(securityId)); }
    catch (e) { toast?.("Failed to load lots", "error"); }
    finally { setLoading(false); }
  }, [securityId, toast]);
  useEffect(() => { load(); }, [load]);

  const removeLot = async (lot) => {
    if (!window.confirm(`Delete lot from ${lot.acquiredDate}? Any disposals against it will also be removed.`)) return;
    try { await api.deleteLot(lot.id); load(); }
    catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };
  const removeDisposal = async (d) => {
    if (!window.confirm("Delete this sale? Shares will return to the source lot.")) return;
    try { await api.deleteDisposal(d.id); load(); }
    catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  if (loading || !data) {
    return <div className={`px-5 py-4 text-xs ${theme.textSubtle}`}>Loading…</div>;
  }
  const openLots = data.lots.filter(l => Number(l.remainingQuantity) > 0.00001);
  const closedLots = data.lots.filter(l => Number(l.remainingQuantity) <= 0.00001);
  return (
    <div className="p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className={`text-xs ${theme.textSubtle}`}>
          Price: <span className="private-amount" tabIndex={0}>{fmt(data.security.price)}</span>
        </div>
        <button type="button" onClick={() => setShowAdd(true)}
          className="text-xs font-semibold text-violet-500 hover:text-violet-600 flex items-center gap-1">
          <Plus className="w-3 h-3" /> Add lot
        </button>
      </div>

      {/* Open lots table */}
      {openLots.length > 0 ? (
        <div className={`rounded-xl border ${theme.border} overflow-hidden`}>
          <div className={`px-3 py-2 text-[10px] font-semibold ${theme.textSubtle} uppercase tracking-wider ${darkMode ? "bg-slate-800" : "bg-slate-50"}`}>
            Open lots
          </div>
          <div className={`divide-y ${theme.divide}`}>
            {openLots.map(l => {
              // Backend now sets unrealizedKnown=false when either the
              // security has no close_price or the lot has no basis, so
              // we can render "—" instead of showing a spurious loss
              // right after buying (before Plaid reports a fresh price).
              const gain = Number(l.unrealizedGain) || 0;
              const known = l.unrealizedKnown !== false;
              return (
                <div key={l.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                  <div className="flex-1 min-w-0">
                    <div className="font-medium">{l.acquiredDate}</div>
                    <div className={theme.textSubtle}>
                      <span className="private-amount" tabIndex={0}>{Number(l.remainingQuantity).toFixed(4)}</span> @ <span className="private-amount" tabIndex={0}>{fmt(l.costBasisPerShare)}</span>
                    </div>
                  </div>
                  {known ? (
                    <div className={`text-right ${gain >= 0 ? "text-emerald-500" : "text-rose-500"} font-semibold private-amount`} tabIndex={0}>
                      {gain >= 0 ? "+" : ""}{fmt(gain)}
                    </div>
                  ) : (
                    <div className={`text-right text-xs ${theme.textSubtle}`} title="No fresh price for this security yet.">—</div>
                  )}
                  <button type="button" onClick={() => setDisposing(l)}
                    className="px-2 py-1 rounded-lg text-[10px] font-semibold border border-violet-500 text-violet-500 hover:bg-violet-500/10">
                    Sell
                  </button>
                  <button type="button" onClick={() => removeLot(l)}
                    className="p-1 rounded-lg text-rose-500 hover:bg-rose-500/10" title="Delete lot">
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className={`text-xs ${theme.textSubtle} text-center py-2`}>
          No open lots. Add one to start tracking cost basis.
        </div>
      )}

      {/* Realized disposals */}
      {data.disposals.length > 0 && (
        <div className={`rounded-xl border ${theme.border} overflow-hidden`}>
          <div className={`px-3 py-2 text-[10px] font-semibold ${theme.textSubtle} uppercase tracking-wider ${darkMode ? "bg-slate-800" : "bg-slate-50"}`}>
            Realized sales
          </div>
          <div className={`divide-y ${theme.divide}`}>
            {data.disposals.map(d => (
              <div key={d.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                <div className="flex-1 min-w-0">
                  <div className="font-medium">{d.disposalDate}</div>
                  <div className={theme.textSubtle}>
                    <span className="private-amount" tabIndex={0}>{Number(d.quantity).toFixed(4)}</span> @ <span className="private-amount" tabIndex={0}>{fmt(d.pricePerShare)}</span>
                    {d.washSale ? (
                      <span className="ml-2 text-rose-500 font-semibold" title={
                        Number(d.disallowedLoss) > 0
                          ? `${fmt(d.disallowedLoss)} of loss disallowed by matching purchase in ±30 day window`
                          : "Matching purchase within ±30 days — some or all of this loss is disallowed"
                      }>
                        WASH SALE{Number(d.disallowedLoss) > 0 ? ` · ${fmt(d.disallowedLoss)}` : ""}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className={`text-right font-semibold ${Number(d.realizedGain) >= 0 ? "text-emerald-500" : "text-rose-500"} private-amount`} tabIndex={0}>
                  {Number(d.realizedGain) >= 0 ? "+" : ""}{fmt(d.realizedGain)}
                </div>
                <button type="button" onClick={() => removeDisposal(d)}
                  className="p-1 rounded-lg text-rose-500 hover:bg-rose-500/10" title="Undo sale">
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <LotFormSheet open={showAdd} onClose={() => setShowAdd(false)} securityId={securityId}
        accountId={accountId} theme={theme} darkMode={darkMode} toast={toast}
        onSaved={() => { setShowAdd(false); load(); }} />
      <DisposeFormSheet open={!!disposing} onClose={() => setDisposing(null)} lot={disposing}
        currentPrice={data.security.price}
        theme={theme} darkMode={darkMode} toast={toast}
        onSaved={() => { setDisposing(null); load(); }} />
    </div>
  );
}

function LotFormSheet({ open, onClose, securityId, accountId, theme, darkMode, toast, onSaved }) {
  const [form, setForm] = useState({ acquired_date: new Date().toISOString().slice(0, 10),
    quantity: "", cost_basis_per_share: "", notes: "", reinvest: false });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setForm({ acquired_date: new Date().toISOString().slice(0, 10),
      quantity: "", cost_basis_per_share: "", notes: "", reinvest: false });
  }, [open]);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  const save = async () => {
    if (!(Number(form.quantity) > 0) || !(Number(form.cost_basis_per_share) >= 0)) {
      toast?.("Quantity and cost basis are required", "error"); return;
    }
    if (form.reinvest && !accountId) {
      toast?.("Reinvest requires the brokerage account so the dividend txn can be recorded", "error"); return;
    }
    setSaving(true);
    try {
      await api.addLot(securityId, {
        acquired_date: form.acquired_date,
        quantity: Number(form.quantity),
        cost_basis_per_share: Number(form.cost_basis_per_share),
        account_id: accountId || null,
        notes: form.notes || null,
        reinvest: !!form.reinvest,
      });
      toast?.(form.reinvest ? "Reinvested dividend + lot recorded" : "Lot added", "success");
      onSaved();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Add lot" theme={theme}>
      <div className="space-y-3">
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Acquired date</label>
          <input type="date" value={form.acquired_date}
            onChange={e => setForm({ ...form, acquired_date: e.target.value })} className={inputCls} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Quantity</label>
            <input type="number" step="0.0001" value={form.quantity}
              onChange={e => setForm({ ...form, quantity: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Cost / share</label>
            <input type="number" step="0.0001" value={form.cost_basis_per_share}
              onChange={e => setForm({ ...form, cost_basis_per_share: e.target.value })} className={inputCls} />
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Notes</label>
          <input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}
            placeholder="e.g. 401k rollover" className={inputCls} />
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={!!form.reinvest}
            onChange={e => setForm({ ...form, reinvest: e.target.checked })}
            className="w-4 h-4 accent-violet-500 mt-0.5" />
          <div className="flex-1">
            <div>Reinvested dividend / distribution</div>
            <div className={`text-[10px] ${theme.textSubtle}`}>
              Also records an <em>Interest &amp; Dividends</em> income transaction on this account (quantity × price) so the money lands on Schedule B automatically.
            </div>
          </div>
        </label>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>Cancel</button>
          <button type="button" onClick={save} disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {saving ? "Saving…" : form.reinvest ? "Record reinvest" : "Add lot"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function DisposeFormSheet({ open, onClose, lot, currentPrice, theme, darkMode, toast, onSaved }) {
  const [form, setForm] = useState({ disposal_date: new Date().toISOString().slice(0, 10),
    quantity: "", price_per_share: "", notes: "" });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open && lot) setForm({
      disposal_date: new Date().toISOString().slice(0, 10),
      quantity: String(lot.remainingQuantity || ""),
      price_per_share: String(currentPrice || ""),
      notes: "",
    });
  }, [open, lot, currentPrice]);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  const save = async () => {
    if (!lot) return;
    const q = Number(form.quantity); const px = Number(form.price_per_share);
    if (!(q > 0) || !(px >= 0)) {
      toast?.("Quantity and price required", "error"); return;
    }
    if (q > Number(lot.remainingQuantity) + 1e-8) {
      toast?.(`Only ${Number(lot.remainingQuantity).toFixed(4)} shares remain in that lot`, "error"); return;
    }
    setSaving(true);
    try {
      const r = await api.addDisposal({
        lot_id: lot.id, disposal_date: form.disposal_date,
        quantity: q, price_per_share: px,
        notes: form.notes || null,
      });
      if (r.isWashSale) toast?.("Sale recorded — wash sale flagged", "warning");
      else toast?.(`Realized ${r.realizedGain >= 0 ? "+" : ""}${fmt(r.realizedGain)}`, "success");
      onSaved();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };
  const preview = lot && Number(form.quantity) > 0 && Number(form.price_per_share) >= 0
    ? (Number(form.price_per_share) - Number(lot.costBasisPerShare)) * Number(form.quantity)
    : 0;
  return (
    <Sheet open={open} onClose={onClose} title={lot ? `Sell lot from ${lot.acquiredDate}` : "Sell lot"} theme={theme}>
      {lot && (
        <div className="space-y-3">
          <div className={`rounded-xl border ${theme.border} p-3 text-xs ${theme.textSubtle}`}>
            Remaining: <span className="private-amount" tabIndex={0}>{Number(lot.remainingQuantity).toFixed(4)}</span> shares · Cost: <span className="private-amount" tabIndex={0}>{fmt(lot.costBasisPerShare)}</span>/share
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Sale date</label>
            <input type="date" value={form.disposal_date}
              onChange={e => setForm({ ...form, disposal_date: e.target.value })} className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Quantity</label>
              <input type="number" step="0.0001" value={form.quantity}
                onChange={e => setForm({ ...form, quantity: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Price / share</label>
              <input type="number" step="0.0001" value={form.price_per_share}
                onChange={e => setForm({ ...form, price_per_share: e.target.value })} className={inputCls} />
            </div>
          </div>
          <div className={`rounded-xl border ${theme.border} p-3 text-xs`}>
            <span className={theme.textSubtle}>Realized gain: </span>
            <span className={`font-semibold private-amount ${preview >= 0 ? "text-emerald-500" : "text-rose-500"}`} tabIndex={0}>
              {preview >= 0 ? "+" : ""}{fmt(preview)}
            </span>
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Notes</label>
            <input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}
              className={inputCls} />
          </div>
          <div className="flex gap-2 pt-2">
            <button type="button" onClick={onClose}
              className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>Cancel</button>
            <button type="button" onClick={save} disabled={saving}
              className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
              {saving ? "Recording…" : "Record sale"}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

// notes extracted to features/notes.jsx.

// automations_2 extracted to features/automations.jsx (second block merged).

// UsersPanel extracted to features/settings.jsx.

// MobileBanksSection extracted to features/settings.jsx.

// ─── Settings Panel ───────────────────────────────────────────────────────────
// SaveBar extracted to features/settings.jsx.

// week_days extracted to features/settings.jsx (sole consumer).

// PushDevicesPanel extracted to features/settings.jsx.

// BiometricLockPanel extracted to features/settings.jsx.

// SettingsPanel extracted to features/settings.jsx.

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

// ─── Microsoft Sign-In redirect landing page ─────────────────────────────────
// After msal.loginRedirect(), the browser navigates to Microsoft, the user
// signs in, then Microsoft redirects back to /auth#code=<...>&state=<...>.
// This component runs when we detect that URL shape, calls MSAL's
// handleRedirectPromise to exchange the code for an ID token (using PKCE
// state MSAL stashed in localStorage before the redirect), then hands the
// ID token to our backend for the standard find-or-create + JWT dance.
// ─── Joint invite redemption screen ───────────────────────────────────────────
// Handles /#joint-invite?t=<token> URLs from the invitation email. If the
// user isn't signed in yet, we surface the sign-in screen with a hint
// message; the sign-in flow itself creates the users row (as is_guest_only
// if the email isn't on the allowlist) and auto-accepts the invitation.
// If the user IS signed in, we POST /joint/accept, then switch context
// to the owner and reload.
// JointInviteScreen + JointContextDropdown moved to screens.jsx.

// ─── Sharing settings section (owner-only, joint_enabled gated) ───────────────
// Owner enables the whole feature via a toggle at the top. Once
// CreditInBudgetsToggle extracted to features/settings.jsx.

// enabled, they can invite emails, edit permissions, revoke shares,
// and see the audit log inline. Guests never see this section.
// JointSharingSection extracted to features/settings.jsx.

// MsRedirectScreen + LogoutScreen moved to screens.jsx.

// ─── Root ─────────────────────────────────────────────────────────────────────
export default function App() {
  const auth = useAuth();
  // /logout is a real path (SPA fallback in nginx serves index.html for
  // it, then this branch renders LogoutScreen). Kept out of the auth
  // check so an already-signed-out user landing here still sees the
  // confirmation instead of being bounced to the sign-in page.
  if (typeof window !== "undefined" && window.location.pathname === "/logout") {
    return <LogoutScreen />;
  }
  // /auth with an MSAL response fragment: Microsoft has redirected the
  // browser back to us after sign-in. Bypass the normal auth check and
  // let MsRedirectScreen finish the code-for-token exchange before
  // hitting our backend. Matches ?code=… or #code=… (MSAL v3 defaults
  // to fragment mode for SPA registrations).
  if (typeof window !== "undefined"
      && window.location.pathname === "/auth"
      && /[#?&](code|error)=/.test(window.location.hash + window.location.search)) {
    return <MsRedirectScreen />;
  }
  // /#joint-invite?t=<token> — invitation redemption from the email.
  // Signed-in users accept immediately; signed-out users see a prompt
  // to sign in first (the sign-in flow then auto-accepts).
  if (typeof window !== "undefined") {
    const m = /^#joint-invite\?t=([^&]+)/.exec(window.location.hash);
    if (m) {
      const token = decodeURIComponent(m[1]);
      // Strip the token from the URL so it doesn't linger in history.
      try { window.history.replaceState(null, "", window.location.pathname); } catch { /* ok */ }
      // Stash so we can pick it up after sign-in.
      try { sessionStorage.setItem("coinvane_joint_invite_token", token); } catch { /* ok */ }
    }
  }
  const pendingInvite = (() => {
    try { return sessionStorage.getItem("coinvane_joint_invite_token"); } catch { return null; }
  })();
  // Only render the accept flow AFTER the user is signed in. Signed-
  // out users fall through to AuthScreen; once they sign in, the
  // sessionStorage token is picked up here on re-render and the
  // acceptance completes automatically.
  if (pendingInvite && !auth.loading && auth.user) {
    return <JointInviteScreen
      token={pendingInvite}
      isSignedIn={true}
      onDone={() => {
        try { sessionStorage.removeItem("coinvane_joint_invite_token"); } catch { /* ok */ }
      }}
    />;
  }
  if (auth.loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1.2, ease: "linear" }}
          className="w-8 h-8 rounded-full border-2 border-violet-200 border-t-violet-500" />
      </div>
    );
  }
  if (!auth.user) {
    return <AuthScreen onAuth={auth} />;
  }
  return (
    <ToastProvider>
      <DataProvider enabled={!!auth.user}>
        <Shell user={auth.user} onLogout={auth.logout} refreshUser={auth.refresh} />
      </DataProvider>
    </ToastProvider>
  );
}
