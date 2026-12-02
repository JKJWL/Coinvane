// SPDX-License-Identifier: AGPL-3.0-or-later
//
// App - the root routing gate. Decides which top-level screen to mount:
//
//   /logout                          -> LogoutScreen (always, bypasses
//                                        auth so a signed-out user still
//                                        sees the confirmation)
//   /auth with ?code= or #code=      -> MsRedirectScreen (MSAL finishes
//                                        the code-for-token exchange)
//   /#joint-invite?t=<token>         -> stashed to sessionStorage; after
//                                        sign-in, JointInviteScreen
//                                        accepts the invite
//   auth.loading                     -> spinner
//   !auth.user                       -> AuthScreen (sign-in)
//   signed in                        -> ToastProvider > DataProvider > Shell
//
// Shell owns every tab, the top bar, the mobile nav, the sidebar, the
// biometric lock gate, the keyboard shortcuts, and the broadcast
// banners. App itself just decides WHICH top-level screen renders and
// wraps the authed tree with providers.

import React from "react";
import { motion } from "framer-motion";
import { useAuth } from "./hooks/useAuth.js";
import { DataProvider } from "./context/DateContext.jsx";
import { ToastProvider } from "./components/overlays.jsx";
import { AuthScreen } from "./features/auth.jsx";
import { Shell } from "./components/Shell.jsx";
import {
  JointInviteScreen, MsRedirectScreen, LogoutScreen,
} from "./screens.jsx";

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
  // hitting our backend. Matches ?code=... or #code=... (MSAL v3
  // defaults to fragment mode for SPA registrations).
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
