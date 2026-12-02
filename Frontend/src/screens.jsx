// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Top-level screens + header-adornment components extracted from
// App.jsx. All six are self-contained — they take props or hit the
// API directly, no app-scope closures. Grouped here because they all
// render auth/session-adjacent surfaces.
//
// Screens (rendered directly by App()):
//   - MsRedirectScreen     — catches /auth#code=... after Microsoft
//                            redirects back from login.microsoftonline.com
//   - LogoutScreen         — the /logout landing page (Entra
//                            front-channel logout URL points here)
//   - JointInviteScreen    — redeems a #joint-invite?t=<token> URL
//   - LockScreen           — biometric app-lock overlay
//
// Adornments (rendered inside Shell's header):
//   - BroadcastBanner      — admin instance-wide message slip
//   - JointContextDropdown — household-sharing context switcher
//
// Two biometric-lock helpers are ALSO exported because Shell's
// visibility-change effect uses them to decide whether to re-lock.
// Everything else stays module-local.

import React, { useState, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import {
  AlertCircle, Info, X, DollarSign, Users, ChevronDown, CheckCircle2,
} from "lucide-react";
import { api, setToken, setContextUserId, getContextUserId } from "./api/client.js";
import { unlockBiometric, biometricMethodName } from "./webauthn.js";

// ─── Biometric lock helpers ───────────────────────────────────────────
// `BIOMETRIC_UNLOCKED_KEY` is the localStorage key stamped on each
// successful unlock. Shell reads it via `readUnlockedAt` (exported)
// to decide whether a visibility-change should re-lock the app.
// `writeUnlockedAt` is only called from here (LockScreen's doUnlock)
// so it stays internal.
const BIOMETRIC_UNLOCKED_KEY = "coinvane_biometric_unlocked_at";
export const BIOMETRIC_IDLE_LOCK_MIN = 5; // re-lock after 5 min hidden
export function readUnlockedAt() {
  try { return Number(localStorage.getItem(BIOMETRIC_UNLOCKED_KEY) || 0); }
  catch { return 0; }
}
function writeUnlockedAt(ts) {
  try { localStorage.setItem(BIOMETRIC_UNLOCKED_KEY, String(ts)); } catch { /* noop */ }
}

// ─── LockScreen ───────────────────────────────────────────────────────
// Biometric app-lock overlay. Mounted by Shell on cold-start when the
// user has biometric_lock_enabled + at least one enrolled credential +
// WebAuthn is supported. Does NOT touch the JWT — an expired session
// still falls back to the normal Google/MS/OTL sign-in flow at
// api/client.js level. This lock is purely a client-side reveal gate.
export function LockScreen({ theme, darkMode, onUnlocked, onLogout, userEmail }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const doUnlock = useCallback(async () => {
    setBusy(true); setErr(null);
    const r = await unlockBiometric();
    setBusy(false);
    if (r.ok) {
      writeUnlockedAt(Date.now());
      onUnlocked?.();
    } else if (r.reason === "denied") {
      setErr("Cancelled. Try again.");
    } else {
      setErr("Couldn't verify. Try again or sign out.");
    }
  }, [onUnlocked]);
  // Deliberately do NOT auto-fire the biometric prompt on mount — the
  // WebAuthn spec requires a user activation (tap), and browsers will
  // reject navigator.credentials.get() called from a bare effect with
  // NotAllowedError. The big button below is the entry point.
  return (
    <div className={`fixed inset-0 z-[100] flex items-center justify-center ${darkMode ? "bg-slate-950" : "bg-slate-50"} safe-pt safe-pb px-6`}>
      <div className="w-full max-w-xs text-center space-y-6">
        <div className="mx-auto w-16 h-16 rounded-2xl bg-violet-500 flex items-center justify-center text-white text-2xl font-bold">$</div>
        <div>
          <div className={`text-2xl font-bold ${theme.text}`}>Coinvane locked</div>
          <div className={`text-sm ${theme.textSubtle} mt-1`}>
            Signed in as <span className="font-medium">{userEmail || "you"}</span>
          </div>
        </div>
        <button type="button" onClick={doUnlock} disabled={busy}
          className="w-full py-3 rounded-2xl bg-violet-500 text-white font-semibold text-sm shadow-lg shadow-violet-500/30 disabled:opacity-60">
          {busy ? "Verifying…" : `Unlock with ${biometricMethodName()}`}
        </button>
        {err && <div className="text-xs text-rose-500">{err}</div>}
        <button type="button" onClick={onLogout}
          className={`text-xs ${theme.textSubtle} hover:text-rose-500`}>
          Sign out instead
        </button>
      </div>
    </div>
  );
}

// ─── BroadcastBanner ──────────────────────────────────────────────────
// Yellow / amber / rose slip pinned below the top header on BOTH
// desktop and mobile. Fetches active broadcasts on mount and every 5
// minutes (cheap read, keeps a maintenance notice fresh without
// needing a page reload). Per-user dismiss is stored in localStorage
// as a set of ids — deliberately not persisted server-side because
// it's ephemeral UI state and a device swap re-showing an active
// broadcast is fine.
const BROADCAST_DISMISS_KEY = "coinvane_dismissed_broadcasts";
function readDismissed() {
  try {
    const raw = localStorage.getItem(BROADCAST_DISMISS_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.map(Number) : []);
  } catch { return new Set(); }
}
function writeDismissed(set) {
  try { localStorage.setItem(BROADCAST_DISMISS_KEY, JSON.stringify(Array.from(set))); }
  catch { /* localStorage disabled — banner just re-shows next load */ }
}
export function BroadcastBanner({ theme, darkMode }) {
  const [items, setItems] = useState([]);
  const [dismissed, setDismissed] = useState(() => readDismissed());
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const rows = await api.myBroadcasts();
        if (!cancelled) setItems(Array.isArray(rows) ? rows : []);
      } catch { /* silently no-op — banner is opportunistic */ }
    };
    load();
    const t = setInterval(load, 5 * 60 * 1000);
    return () => { cancelled = true; clearInterval(t); };
  }, []);
  const visible = items.filter(b => !dismissed.has(Number(b.id)));
  if (!visible.length) return null;
  const dismiss = (id) => {
    const next = new Set(dismissed);
    next.add(Number(id));
    writeDismissed(next);
    setDismissed(next);
  };
  const stylesForSeverity = (sev) => {
    if (sev === "critical") {
      return darkMode
        ? { bg: "bg-rose-500/10 border-rose-500/40", text: "text-rose-300", icon: "text-rose-400" }
        : { bg: "bg-rose-50 border-rose-300", text: "text-rose-800", icon: "text-rose-600" };
    }
    if (sev === "warning") {
      return darkMode
        ? { bg: "bg-amber-500/10 border-amber-500/40", text: "text-amber-200", icon: "text-amber-400" }
        : { bg: "bg-amber-50 border-amber-300", text: "text-amber-900", icon: "text-amber-600" };
    }
    return darkMode
      ? { bg: "bg-sky-500/10 border-sky-500/40", text: "text-sky-200", icon: "text-sky-400" }
      : { bg: "bg-sky-50 border-sky-300", text: "text-sky-900", icon: "text-sky-600" };
  };
  return (
    <div>
      {visible.map(b => {
        const s = stylesForSeverity(b.severity);
        const Icon = b.severity === "critical" ? AlertCircle
                  : b.severity === "warning"  ? AlertCircle
                  :                              Info;
        return (
          <div key={b.id}
            className={`border-b ${s.bg} ${s.text} px-4 py-2.5 flex items-start gap-3 text-sm`}>
            <Icon className={`w-4 h-4 mt-0.5 flex-shrink-0 ${s.icon}`} />
            <div className="flex-1 whitespace-pre-wrap break-words">{b.message}</div>
            <button type="button" onClick={() => dismiss(b.id)}
              className={`${s.text} opacity-60 hover:opacity-100 transition-opacity flex-shrink-0`}
              aria-label="Dismiss">
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ─── JointInviteScreen ────────────────────────────────────────────────
// Redeems a #joint-invite?t=<token> URL. When the user is already
// signed in, immediately POSTs /joint/accept + switches context. When
// not signed in, shows a "sign in to accept" prompt and clears the
// hash on Done so the user can land on the normal AuthScreen.
export function JointInviteScreen({ token, isSignedIn, onDone }) {
  const [status, setStatus] = useState(isSignedIn ? "accepting" : "signin");
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!isSignedIn) return;
    (async () => {
      try {
        const r = await api.jointAccept(token);
        setContextUserId(r.owner_user_id);
        setStatus("done");
        setTimeout(() => window.location.replace("/"), 400);
      } catch (e) {
        setErr(e.message || "Could not accept this invitation.");
        setStatus("error");
      }
    })();
  }, [isSignedIn, token]);
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-violet-900 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md p-8 text-center">
        <div className="w-11 h-11 rounded-xl bg-violet-500 flex items-center justify-center shadow-sm shadow-violet-500/40 mx-auto mb-4">
          <DollarSign className="w-6 h-6 text-white" />
        </div>
        <h1 className="text-xl font-bold text-slate-900 mb-2">Joint account invitation</h1>
        {status === "signin" && (
          <>
            <p className="text-sm text-slate-600 mb-4">Sign in with the invited email to accept.</p>
            <button onClick={() => { onDone(); window.location.hash = ""; }}
              className="w-full py-2.5 rounded-full bg-violet-500 text-white text-sm font-semibold">
              Go to sign in
            </button>
            <p className="text-[11px] text-slate-400 mt-3">Link expires in 7 days.</p>
          </>
        )}
        {status === "accepting" && (
          <p className="text-sm text-slate-600">Accepting your invitation…</p>
        )}
        {status === "done" && (
          <p className="text-sm text-emerald-600">Accepted — switching context…</p>
        )}
        {status === "error" && (
          <>
            <p className="text-sm text-rose-600 mb-3">{err}</p>
            <button onClick={() => { window.location.replace("/"); }}
              className="text-sm text-slate-600 underline">Go home</button>
          </>
        )}
      </div>
    </div>
  );
}

// ─── JointContextDropdown ─────────────────────────────────────────────
// Rendered in the Shell header when the user has ≥1 accessible context
// beyond their own (or is a guest-only user). Switching context stamps
// the id in localStorage and reloads so every downstream fetch picks
// it up cleanly (no per-component refetch coordination).
export function JointContextDropdown({ theme, darkMode, user }) {
  const [contexts, setContexts] = useState([]);
  const [open, setOpen] = useState(false);
  const current = getContextUserId();
  useEffect(() => {
    api.jointListContexts().then(r => setContexts(r.contexts || [])).catch(() => setContexts([]));
  }, []);
  // Hide when there's nothing to switch to.
  if (contexts.length <= 1 && !user?.is_guest_only) return null;
  const active = contexts.find(c => (current == null && c.role === "owner") || c.user_id === current)
    || contexts[0];
  return (
    <div className="relative">
      <button onClick={() => setOpen(o => !o)}
        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium ${theme.surface} border ${theme.border}`}>
        <Users className={`w-3.5 h-3.5 ${theme.textMuted}`} />
        <span className="truncate max-w-[140px]">{active?.label || "My data"}</span>
        <ChevronDown className={`w-3 h-3 ${theme.textSubtle}`} />
      </button>
      {open && (
        <div className={`absolute right-0 mt-1.5 w-64 z-50 rounded-xl ${theme.surface} border ${theme.border} shadow-lg overflow-hidden`}>
          {contexts.map(c => {
            const isActive = (current == null && c.role === "owner") || c.user_id === current;
            return (
              <button key={c.user_id} onClick={() => {
                setContextUserId(c.role === "owner" ? null : c.user_id);
                window.location.replace("/");
              }}
                className={`w-full text-left px-3 py-2.5 text-xs flex items-center justify-between hover:bg-violet-500/10 ${isActive ? "bg-violet-500/10" : ""}`}>
                <div className="min-w-0">
                  <div className={`font-medium truncate ${isActive ? "text-violet-500" : ""}`}>{c.label}</div>
                  <div className={`text-[10px] ${theme.textSubtle} truncate`}>{c.role}{c.email ? ` · ${c.email}` : ""}</div>
                </div>
                {isActive && <CheckCircle2 className="w-3.5 h-3.5 text-violet-500 flex-shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── MsRedirectScreen ─────────────────────────────────────────────────
// Catches /auth?code=… (or /auth#code=…) after Microsoft redirects
// the browser back from login.microsoftonline.com. Dynamically loads
// MSAL, calls handleRedirectPromise(), POSTs the resulting ID token
// to /auth/microsoft, then full-page-reloads into the authed shell.
//
// ⚠ Config inside the `PublicClientApplication` ctor MUST match the
// config used by the initial loginRedirect() call byte-for-byte —
// MSAL looks up its pending-state entry in localStorage keyed by the
// authority+redirectUri hash. Any mismatch (including a stray
// trailing slash) and handleRedirectPromise returns null with no
// visible error. Both reads pull from /auth/public-config to keep
// them in sync.
export function MsRedirectScreen() {
  const [error, setError] = useState(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const cfg = await api.publicConfig();
        if (!cfg.microsoftClientId) {
          throw new Error("Microsoft Sign-In is not configured on the server");
        }
        const { PublicClientApplication } = await import("@azure/msal-browser");
        // Config must match the loginRedirect call byte-for-byte — MSAL
        // uses these to locate the state it stashed before redirect.
        // Authority + redirectUri MUST match the config used at
        // loginRedirect time byte-for-byte, or MSAL can't locate the
        // state it stashed in localStorage. Both come from public-
        // config so both sides read from the same source of truth.
        const msal = new PublicClientApplication({
          auth: {
            clientId: cfg.microsoftClientId,
            authority: `https://login.microsoftonline.com/${cfg.microsoftTenant || "common"}`,
            redirectUri: cfg.microsoftRedirectUri || (window.location.origin + "/auth"),
            // MSAL v3 defaults this to true — after handleRedirectPromise
            // processes the response it navigates the browser back to
            // whatever URL was active when loginRedirect was called (in
            // our case "/"). That would happen BEFORE our code can hand
            // the ID token to the backend, so the sign-in silently
            // never completes. Turning it off lets our own code decide
            // when to navigate (which we do at the end of the flow).
            navigateToLoginRequestUrl: false,
          },
          cache: { cacheLocation: "localStorage" },
        });
        await msal.initialize();
        const result = await msal.handleRedirectPromise();
        if (cancelled) return;
        if (!result?.idToken) {
          throw new Error("Microsoft sign-in did not return an ID token");
        }
        const res = await api.microsoftLogin(result.idToken);
        setToken(res.token);
        // Full page reload wipes the /auth#code=... URL and re-mounts
        // App, which now sees the JWT in localStorage and drops into
        // the authed shell.
        window.location.replace("/");
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[MS Redirect]", e);
        if (!cancelled) {
          setError(e?.errorMessage || e?.message || "Microsoft sign-in failed");
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-violet-900 flex items-center justify-center p-4 safe-pt safe-pb">
      <motion.div
        initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 20, stiffness: 200 }}
        className="bg-white rounded-3xl shadow-2xl w-full max-w-md p-8 text-center space-y-5"
      >
        <div className="w-11 h-11 mx-auto rounded-xl bg-violet-500 flex items-center justify-center shadow-sm shadow-violet-500/40">
          <DollarSign className="w-6 h-6 text-white" />
        </div>
        {error ? (
          <>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Microsoft sign-in failed</h1>
              <p className="text-sm text-rose-600 mt-2 break-words">{error}</p>
            </div>
            <button type="button"
              onClick={() => { window.location.replace("/"); }}
              className="w-full py-3 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600">
              Back to sign-in
            </button>
          </>
        ) : (
          <div className="flex flex-col items-center gap-3">
            <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1, ease: "linear" }}
              className="w-8 h-8 rounded-full border-2 border-slate-200 border-t-violet-500" />
            <div className="text-sm text-slate-600">Completing Microsoft sign-in…</div>
          </div>
        )}
      </motion.div>
    </div>
  );
}

// ─── LogoutScreen ─────────────────────────────────────────────────────
// Registered as the Front-channel logout URL on the Entra app so
// Microsoft can hit /logout in a hidden iframe / redirect during a
// global sign-out. Also usable directly if the user pastes /logout
// into their address bar. Clears our session synchronously on mount
// and shows a friendly confirmation.
export function LogoutScreen() {
  useEffect(() => {
    try { setToken(null); } catch { /* localStorage disabled — non-fatal */ }
  }, []);
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-violet-900 flex items-center justify-center p-4 safe-pt safe-pb">
      <motion.div
        initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 20, stiffness: 200 }}
        className="bg-white rounded-3xl shadow-2xl w-full max-w-md p-8 text-center space-y-5"
      >
        <div className="w-11 h-11 mx-auto rounded-xl bg-violet-500 flex items-center justify-center shadow-sm shadow-violet-500/40">
          <DollarSign className="w-6 h-6 text-white" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-slate-900">You've been signed out</h1>
          <p className="text-sm text-slate-600 mt-2">
            Your Coinvane session on this device has ended.
          </p>
        </div>
        <button type="button"
          onClick={() => { window.location.replace("/"); }}
          className="w-full py-3 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600">
          Sign back in
        </button>
      </motion.div>
    </div>
  );
}
