// SPDX-License-Identifier: AGPL-3.0-or-later
//
// PlaidLinkButton — the "Connect Bank" CTA used across the app
// (AccountsTab, MobileBanksSection, AuthScreen). Extracted so
// features/settings.jsx (which mounts MobileBanksSection) can import
// it without circling back to App.jsx.
//
// Behavior preserved byte-for-byte: Plaid Link token fetch, OAuth
// redirect-return handling (banks like Chase send users back with
// ?oauth_state_id), Stage 3 merge-candidate modal for re-linking
// imported manual accounts. Load-bearing patterns kept:
//   - Tri-state `_plaidEnabled` (null while /me loads, true/false
//     after) so manual-only instances don't fire a 404 link-token
//     fetch on mount.
//   - `receivedRedirectUri` is set ONLY on OAuth-return pages,
//     otherwise Plaid treats every page as mid-flow.
//   - `autoOpenedRef` guards the auto-open-on-ready effect from
//     firing twice during React 18 StrictMode double-invoke.

import React, { useState, useEffect, useCallback, useRef } from "react";
import { motion } from "framer-motion";
import { Link2 } from "lucide-react";
import { usePlaidLink } from "react-plaid-link";
import { useAuth } from "../hooks/useAuth.js";
import { api } from "../api/client.js";
import { useToast } from "./overlays.jsx";

// Detect OAuth redirect-return (banks like Chase send users back with this param)
const PLAID_OAUTH_RETURN = typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("oauth_state_id");

function PlaidLinkButton({ onSuccess, full = false }) {
  const toast = useToast();
  // Manual-only mode flag. useAuth() is a plain hook (not context-
  // backed) so each call is an independent state instance that starts
  // at user=null while refetching /me — we CANNOT default plaid_enabled
  // to true during that window or every mount fires a 404 link-token
  // fetch and toasts "Could not start Plaid: Not found" on a disabled
  // instance. Tri-state:
  //   null   — user still loading; wait
  //   true   — plaid enabled; allow fetch
  //   false  — manual-only; render nothing, no fetch
  const { user: _plaidUser } = useAuth();
  const _plaidEnabled = _plaidUser == null
    ? null
    : _plaidUser.plaid_enabled !== false;

  const [linkToken, setLinkToken] = useState(
    PLAID_OAUTH_RETURN ? sessionStorage.getItem("plaid_link_token") : null
  );
  const [tokenError, setTokenError] = useState(false);
  const [exchanging, setExchanging] = useState(false);
  const autoOpenedRef = useRef(false);
  // Stage 3 — merge candidates returned by /plaid/exchange when a
  // freshly-linked Plaid account matches an imported manual account
  // by name + institution. Modal walks the user through per-candidate
  // Merge or Keep-Separate. Empty until an exchange comes back with a
  // non-empty list.
  const [mergeCandidates, setMergeCandidates] = useState([]);
  const [mergeBusy, setMergeBusy] = useState(false);

  const fetchToken = useCallback(async () => {
    setTokenError(false);
    try {
      const r = await api.createLinkToken({ includeInvestments: true });
      sessionStorage.setItem("plaid_link_token", r.link_token);
      setLinkToken(r.link_token);
      return r.link_token;
    } catch (e) {
      setTokenError(true);
      toast?.("Could not start Plaid: " + (e.message || "network error"), "error");
      return null;
    }
  }, [toast]);

  // Initial token fetch. Wait for user to load (_plaidEnabled === null)
  // and skip entirely in manual-only mode (=== false) — otherwise this
  // fires an unconditional POST /plaid/link-token that 404s and toasts
  // an unhelpful "Could not start Plaid: Not found" on every mount.
  useEffect(() => {
    if (_plaidEnabled !== true) return;
    if (!PLAID_OAUTH_RETURN && !linkToken) fetchToken();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [_plaidEnabled]);

  const { open, ready, error: plaidError } = usePlaidLink({
    token: linkToken,
    receivedRedirectUri: PLAID_OAUTH_RETURN ? window.location.href : undefined,
    onSuccess: async (public_token, metadata) => {
      setExchanging(true);
      try {
        const res = await api.exchangePublicToken(public_token, metadata);
        sessionStorage.removeItem("plaid_link_token");
        toast?.(`Connected ${metadata?.institution?.name || "your bank"} successfully`, "success");
        // Refetch a fresh token in case user wants to link another bank
        fetchToken();
        onSuccess?.();
        // If any freshly-linked accounts match imported manual ones,
        // pop the merge modal. User confirms per row; overlap-window
        // transaction dedup is handled server-side on the next sync
        // (tryAdoptManual in sync.js). Silently skip when nothing to
        // do so a normal Plaid link stays a single click.
        if (Array.isArray(res?.mergeCandidates) && res.mergeCandidates.length > 0) {
          setMergeCandidates(res.mergeCandidates);
        }
      } catch (e) {
        toast?.("Could not save connection: " + (e.message || "server error"), "error");
      } finally {
        setExchanging(false);
      }
    },
    onExit: (err) => {
      if (err && err.error_code && err.error_code !== "USER_EXIT" && err.error_code !== "USER_CANCELED") {
        toast?.(err.display_message || err.error_message || "Bank link error", "error");
      }
      // Refresh the token after a closed Link session so the next click works
      if (err) fetchToken();
    },
  });

  // OAuth return: auto-open Plaid Link to finish the flow once ready
  useEffect(() => {
    if (PLAID_OAUTH_RETURN && ready && linkToken && !autoOpenedRef.current) {
      autoOpenedRef.current = true;
      open();
      // Clean the OAuth params from the URL bar
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, [ready, linkToken, open]);

  const click = async () => {
    if (exchanging) return;
    if (tokenError || !linkToken) {
      const t = await fetchToken();
      if (!t) return;
      // usePlaidLink takes a tick to become ready after token changes —
      // user can click again, or onReady will let them through next click.
      return;
    }
    if (ready) open();
  };

  const showSpinner = exchanging || (!ready && !tokenError);
  const label =
    exchanging   ? "Linking…"   :
    tokenError   ? "Retry"      :
    !ready       ? "Preparing…" :
                   "Connect Bank";

  // Manual-only mode OR still loading — render nothing. All hooks
  // above still ran in the same order, so the rules-of-hooks contract
  // is preserved. Once user loads, _plaidEnabled becomes true or false
  // and the component either renders the button or stays null.
  if (_plaidEnabled !== true) return null;

  return (
    <>
    <motion.button
      whileTap={{ scale: 0.97 }}
      onClick={click}
      disabled={exchanging}
      className={`flex items-center justify-center gap-2 bg-violet-500 hover:bg-violet-600 active:bg-violet-700 text-white text-sm font-semibold shadow-sm shadow-violet-500/30 transition-colors disabled:opacity-60 ${
        full ? "w-full py-3 mt-2 rounded-xl" : "px-4 py-2.5 rounded-xl"
      }`}
    >
      {showSpinner ? (
        <motion.div
          animate={{ rotate: 360 }}
          transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
          className="w-4 h-4 rounded-full border-2 border-white/40 border-t-white flex-shrink-0"
        />
      ) : (
        <Link2 className="w-4 h-4 flex-shrink-0" />
      )}
      {label}
    </motion.button>

    {/* Stage 3 merge modal — appears when Plaid link returns
        matching imported manual accounts. User confirms or skips
        per candidate. Rendered as a fixed-position overlay so it
        works from any tab. */}
    {mergeCandidates.length > 0 && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60"
        onClick={() => setMergeCandidates([])}>
        <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
          onClick={e => e.stopPropagation()}
          className="w-full max-w-lg bg-white rounded-2xl shadow-2xl p-5 space-y-4">
          <div>
            <div className="text-lg font-bold text-slate-900">Re-link imported account?</div>
            <div className="text-xs text-slate-500 mt-1 leading-relaxed">
              You have {mergeCandidates.length === 1 ? "an imported manual account that matches" : `${mergeCandidates.length} imported manual accounts that match`} what you just linked from Plaid. Merging moves the imported history onto the fresh Plaid connection so future syncs update the same row. Overlapping transactions (last ~30 days) will be deduplicated automatically on the next sync.
            </div>
          </div>
          <div className="space-y-3 max-h-[50vh] overflow-y-auto">
            {mergeCandidates.map((c) => (
              <div key={c.manual.id + ":" + c.plaid.id}
                className="rounded-xl border border-slate-200 p-3 space-y-2">
                <div className="text-sm font-semibold text-slate-900">
                  {c.plaid.name}
                  {c.plaid.institution && (
                    <span className="text-xs text-slate-500 font-normal"> · {c.plaid.institution}</span>
                  )}
                </div>
                <div className="text-xs text-slate-600 grid grid-cols-2 gap-x-3 gap-y-0.5">
                  {c.manual.transactions > 0 && <div><span className="font-mono">{c.manual.transactions}</span> transactions</div>}
                  {c.manual.budgets > 0 && <div><span className="font-mono">{c.manual.budgets}</span> budgets</div>}
                  {c.manual.goals > 0 && <div><span className="font-mono">{c.manual.goals}</span> goals</div>}
                  {c.manual.loans > 0 && <div><span className="font-mono">{c.manual.loans}</span> loans</div>}
                  {c.manual.assets > 0 && <div><span className="font-mono">{c.manual.assets}</span> assets</div>}
                  {c.manual.bills > 0 && <div><span className="font-mono">{c.manual.bills}</span> bills</div>}
                  {c.manual.reconciliations > 0 && <div><span className="font-mono">{c.manual.reconciliations}</span> reconciliations</div>}
                  {c.manual.holdings > 0 && <div><span className="font-mono">{c.manual.holdings}</span> holdings</div>}
                </div>
                <div className="flex gap-2 pt-1">
                  <button type="button" disabled={mergeBusy}
                    onClick={() => setMergeCandidates(prev => prev.filter(x => x !== c))}
                    className="flex-1 py-1.5 rounded-lg text-xs text-slate-500 hover:bg-slate-100 disabled:opacity-40">
                    Keep separate
                  </button>
                  <button type="button" disabled={mergeBusy}
                    onClick={async () => {
                      setMergeBusy(true);
                      try {
                        const r = await api.mergeManualIntoPlaid(c.manual.id, c.plaid.id);
                        const moved = Object.entries(r.moves || {})
                          .filter(([, n]) => n > 0)
                          .map(([k, n]) => `${n} ${k}`)
                          .join(", ") || "no rows";
                        toast?.(`Merged into ${c.plaid.name}: ${moved}`, "success");
                        setMergeCandidates(prev => prev.filter(x => x !== c));
                        onSuccess?.();
                      } catch (e) {
                        toast?.("Merge failed: " + (e.message || ""), "error");
                      } finally {
                        setMergeBusy(false);
                      }
                    }}
                    className="flex-1 py-1.5 rounded-lg text-xs font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-40">
                    {mergeBusy ? "Merging…" : "Merge"}
                  </button>
                </div>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setMergeCandidates([])}
            className="w-full py-2 rounded-xl text-sm font-medium text-slate-500 hover:bg-slate-50">
            Done
          </button>
        </motion.div>
      </div>
    )}
    </>
  );
}

export { PlaidLinkButton };
