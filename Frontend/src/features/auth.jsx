// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Auth feature - the Sign-In screen. Owns three paths:
//   Google SSO     ID-token verify via google-auth-library on server
//   Microsoft SSO  MSAL redirect flow (NOT popup - MS doesn't set
//                  COOP same-origin-allow-popups); dynamic import of
//                  @azure/msal-browser on first click
//   One-Time Link  email -> verify -> optional handoff code for
//                  iOS Safari -> Home-Screen PWA cross-context flow
//
// Everything above the button grid is server-gated via /public-config
// (googleEnabled, microsoftEnabled, oneTimeLinkEnabled). Build-time
// VITE_* envs are fallbacks only - the server decides.
//
// Public export: AuthScreen (sole external consumer: App root).

import React, { useState, useEffect, useRef } from "react";
import { motion } from "framer-motion";
import { Home, DollarSign, Check } from "lucide-react";
import { api } from "../api/client.js";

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

  // Dev sign-in shortcut (double-gated server-side on localhost + env).
  // Never populated in a real deployment; the button only renders here
  // when the backend explicitly says it's enabled.
  const [devEnabled, setDevEnabled] = useState(false);
  const [devEmail, setDevEmail] = useState(null);
  const [devBusy, setDevBusy] = useState(false);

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
      setDevEnabled(!!c.devSignInEnabled);
      setDevEmail(c.devSignInEmail || null);
    }).catch(() => {
      setOtlEnabled(false); setMsEnabled(false); setGoogleEnabled(false);
      setDevEnabled(false);
    });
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

          {/* ─── DEV sign-in (LOCAL DEVELOPMENT ONLY) ─────────────────
              Rendered only when the backend explicitly flags
              devSignInEnabled in /public-config, which is itself double-
              gated on DEV_LOGIN_EMAIL being set AND APP_URL being a
              localhost URL. In a real deployment the backend returns
              devSignInEnabled=false so this block never mounts.
              Deliberately amber + labelled to make it obvious this is
              not a real sign-in path. */}
          {devEnabled && (
            <button type="button"
              disabled={devBusy}
              onClick={async () => {
                if (devBusy) return;
                setErr(""); setDevBusy(true);
                try {
                  const res = await api.devSignIn();
                  onAuth.commitSession(res);
                } catch (e) {
                  setErr(e.message || "Dev sign-in failed");
                  setDevBusy(false);
                }
              }}
              className="w-full py-2.5 rounded-full border-2 border-dashed border-amber-400 bg-amber-50 text-sm font-semibold text-amber-800 hover:bg-amber-100 transition disabled:opacity-60">
              {devBusy ? "Signing in…" : `DEV: Sign in as ${devEmail || "owner"}`}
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

export { AuthScreen };
