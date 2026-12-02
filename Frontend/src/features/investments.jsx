// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Investments feature - the Investments tab + per-security lot tracker.
//
// In source order:
//   InvestmentsTab    top-level tab. KPI tiles (total value, total
//                     gain, with gainCoverage qualifier) + per-
//                     holding list. Expand any security -> LotsPanel.
//   LotsPanel         per-security cost basis + realized gains. Shows
//                     each open lot + its unrealised gain + a dispose
//                     button, plus a disposals history with wash-sale
//                     disallowed-loss amounts where applicable.
//   LotFormSheet      create a new lot. `reinvest:true` also posts a
//                     paired Interest & Dividends income transaction
//                     on the linked account.
//   DisposeFormSheet  sell a lot (whole or partial). Server computes
//                     proportional wash-sale disallowed loss for the
//                     +/-30-day window.
//
// Public export: InvestmentsTab (sole external consumer: Shell).

import React, { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Target, TrendingUp, Settings, DollarSign, Briefcase,
  Trash2, Plus, ChevronRight,
} from "lucide-react";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import { useToast, ConfirmDialog } from "../components/overlays.jsx";
import { fmt } from "../utils/format.js";
import { Sheet } from "../components/Sheet.jsx";
import { KpiCard } from "../components/primitives.jsx";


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

export { InvestmentsTab };
