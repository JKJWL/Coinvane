// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Assets feature — "non-account holdings that still contribute to net
// worth" (vehicles, boats, jewelry, art, collectibles, property).
// Extracted verbatim from App.jsx. Zero behavior change; same prop
// signatures; same API calls.
//
// Components:
//   AssetsPanel      — the per-user Asset list + "Add asset" launcher.
//                      Takes an `onChange` callback that the caller
//                      fires narrow refreshers from (see AccountsTab
//                      + SettingsPanel mount sites in App.jsx).
//   AssetFormSheet   — create / edit an asset. Opens from AssetsPanel.
//   AssetDamageSheet — log damage (subtracts value) or repair (adds it
//                      back) against one asset. Opens from AssetsPanel.
//
// Constants:
//   ASSET_KINDS — the vehicle/boat/jewelry/art/collectible/property/other
//                 picker options. Also imported by Shell's sidebar
//                 (desktop Assets group label resolver).
//
// Helpers:
//   defaultAssetForm() — seed state for a brand-new asset form.
//
// Depreciation methods supported (storage = `depreciation_method`):
//   none              → user maintains current_value manually
//   straight_line     → drops evenly from acquired → salvage over N years
//   declining_balance → drops by X%/yr on remaining value
//   appreciating      → grows by X%/yr (real estate, art, collectibles)
// A "refresh depreciation" button snaps current_value to the projected
// value for today (server owns the compute).

import React, { useState, useEffect, useCallback } from "react";
import { Plus } from "lucide-react";
import { api } from "../api/client.js";
import { fmt } from "../utils/format.js";
import { Sheet } from "../components/Sheet.jsx";

// ─── ASSET_KINDS ──────────────────────────────────────────────────────
export const ASSET_KINDS = [
  { code: "vehicle",     label: "Vehicle" },
  { code: "boat",        label: "Boat" },
  { code: "jewelry",     label: "Jewelry" },
  { code: "art",         label: "Art" },
  { code: "collectible", label: "Collectible" },
  { code: "property",    label: "Property" },
  { code: "other",       label: "Other" },
];

// ─── AssetsPanel ──────────────────────────────────────────────────────
export function AssetsPanel({ theme, darkMode, toast, onChange }) {
  const [assets, setAssets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [damageAsset, setDamageAsset] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setAssets(await api.listAssets()); }
    catch { toast?.("Failed to load assets", "error"); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const refresh = async (asset) => {
    try {
      await api.refreshAssetValue(asset.id);
      toast?.("Value refreshed to projected depreciation", "success");
      load(); onChange?.();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };
  const remove = async (asset) => {
    if (!window.confirm(`Archive "${asset.name}"?`)) return;
    try {
      await api.deleteAsset(asset.id);
      toast?.("Asset archived", "success");
      load(); onChange?.();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const total = assets.reduce((s, a) => s + Number(a.currentValue || 0), 0);

  return (
    <div className={`${theme.surface} rounded-2xl border ${theme.border} overflow-hidden`}>
      <div className={`px-5 py-3.5 border-b ${theme.border} flex items-center justify-between`}>
        <div>
          <h3 className="font-semibold text-sm">Assets &amp; valuables</h3>
          <div className={`text-xs ${theme.textSubtle}`}>
            Total: <span className="private-amount" tabIndex={0}>{fmt(total)}</span> · counted in net worth
          </div>
        </div>
        <button type="button" onClick={() => { setEditing(null); setShowForm(true); }}
          className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-violet-500 text-white hover:bg-violet-600 flex items-center gap-1">
          <Plus className="w-3 h-3" /> Add asset
        </button>
      </div>
      {loading ? (
        <div className={`p-4 text-xs ${theme.textSubtle}`}>Loading…</div>
      ) : assets.length === 0 ? (
        <div className={`p-6 text-center text-xs ${theme.textSubtle}`}>
          No assets tracked. Add a car, boat, or valuable — it'll count toward net worth.
        </div>
      ) : (
        <div className={`divide-y ${theme.divide}`}>
          {assets.map(a => {
            const drop = Number(a.acquiredValue) - Number(a.currentValue);
            const dropPct = Number(a.acquiredValue) > 0
              ? Math.round((drop / Number(a.acquiredValue)) * 100) : 0;
            const projectedDiff = Number(a.projectedValue) - Number(a.currentValue);
            const drift = Math.abs(projectedDiff) >= 1;
            return (
              <div key={a.id} className="flex items-center gap-3 px-5 py-3.5">
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-sm truncate">{a.name}</div>
                  <div className={`text-xs ${theme.textSubtle}`}>
                    {(ASSET_KINDS.find(k => k.code === a.kind) || {}).label || "Other"} ·
                    Acquired {a.acquiredDate} at <span className="private-amount" tabIndex={0}>{fmt(a.acquiredValue)}</span>
                    {drop > 0 && <> · Down {dropPct}%</>}
                  </div>
                  {drift && a.depreciationMethod !== "none" && (
                    <div className={`text-[10px] mt-0.5 ${projectedDiff < 0 ? "text-rose-500" : "text-emerald-500"}`}>
                      Projected {fmt(a.projectedValue)} today —
                      <button type="button" onClick={() => refresh(a)} className="ml-1 underline hover:text-violet-500">
                        refresh
                      </button>
                    </div>
                  )}
                  {a.damageEventCount > 0 && (
                    <div className="text-[10px] mt-0.5 text-rose-500">
                      {a.damageEventCount} damage {a.damageEventCount === 1 ? "event" : "events"} · −<span className="private-amount" tabIndex={0}>{fmt(a.damageTotal)}</span>
                    </div>
                  )}
                  {a.loanAccountId && (
                    <div className={`text-[10px] mt-0.5 ${theme.textSubtle}`}>
                      Loan: <span className="private-name" tabIndex={0}>{a.loanAccountName}</span> · owed <span className="private-amount" tabIndex={0}>{fmt(a.loanBalance)}</span>
                      {" · "}
                      <span className={`font-semibold ${Number(a.netPosition) >= 0 ? "text-emerald-500" : "text-rose-500"}`}>
                        net <span className="private-amount" tabIndex={0}>{fmt(a.netPosition)}</span>
                      </span>
                    </div>
                  )}
                </div>
                <div className="text-right">
                  <div className="text-sm font-semibold private-amount" tabIndex={0}>{fmt(a.currentValue)}</div>
                  <div className="flex items-center gap-1 justify-end flex-wrap">
                    <button type="button" onClick={() => setDamageAsset(a)}
                      className={`text-[10px] ${theme.textSubtle} hover:text-rose-500`}>
                      Log damage
                    </button>
                    <button type="button" onClick={() => { setEditing(a); setShowForm(true); }}
                      className={`text-[10px] ${theme.textSubtle} hover:text-violet-500`}>
                      Edit
                    </button>
                    <button type="button" onClick={() => remove(a)}
                      className={`text-[10px] ${theme.textSubtle} hover:text-rose-500`}>
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <AssetFormSheet open={showForm} onClose={() => { setShowForm(false); setEditing(null); }}
        editing={editing} theme={theme} darkMode={darkMode} toast={toast}
        onSaved={() => { setShowForm(false); setEditing(null); load(); onChange?.(); }} />
      <AssetDamageSheet open={!!damageAsset} onClose={() => setDamageAsset(null)}
        asset={damageAsset} theme={theme} darkMode={darkMode} toast={toast}
        onChanged={() => { load(); onChange?.(); }} />
    </div>
  );
}

// ─── AssetDamageSheet ─────────────────────────────────────────────────
export function AssetDamageSheet({ open, onClose, asset, theme, darkMode, toast, onChanged }) {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState({
    event_date: new Date().toISOString().slice(0, 10),
    description: "",
    value_impact: "",
    kind: "damage",
  });
  const [saving, setSaving] = useState(false);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  useEffect(() => {
    if (!open || !asset) return;
    setForm({
      event_date: new Date().toISOString().slice(0, 10),
      description: "", value_impact: "", kind: "damage",
    });
    setLoading(true);
    api.listAssetDamage(asset.id)
      .then(setEvents)
      .catch(() => toast?.("Failed to load damage log", "error"))
      .finally(() => setLoading(false));
  }, [open, asset, toast]);

  const save = async () => {
    const raw = Number(form.value_impact);
    if (!form.description.trim() || !Number.isFinite(raw) || raw <= 0) {
      toast?.("Description and positive amount required", "error"); return;
    }
    // Damage subtracts value; repair adds it back (negative impact).
    const signed = form.kind === "repair" ? -raw : raw;
    setSaving(true);
    try {
      await api.logAssetDamage(asset.id, {
        event_date: form.event_date,
        description: form.description.trim(),
        value_impact: signed,
      });
      toast?.(form.kind === "repair" ? "Repair logged" : "Damage logged", "success");
      const list = await api.listAssetDamage(asset.id);
      setEvents(list);
      setForm({ ...form, description: "", value_impact: "" });
      onChanged?.();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };

  const remove = async (evt) => {
    if (!window.confirm(`Undo "${evt.description}"? Current value will be restored.`)) return;
    try {
      await api.deleteAssetDamage(evt.id);
      toast?.("Reverted", "success");
      const list = await api.listAssetDamage(asset.id);
      setEvents(list);
      onChanged?.();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  return (
    <Sheet open={open} onClose={onClose} title={asset ? `${asset.name} — damage log` : "Damage log"} theme={theme}>
      <div className="space-y-4">
        <div className={`text-xs ${theme.textSubtle}`}>
          Log damage (fender-bender, hail, scratch) to subtract value, or log a repair to add it back.
          The change flows into net worth and survives depreciation refreshes.
        </div>
        <div className={`${theme.inputBg} border ${theme.border} rounded-xl p-3 space-y-2`}>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={`text-[10px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Kind</label>
              <select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })} className={inputCls}>
                <option value="damage">Damage (subtracts)</option>
                <option value="repair">Repair (adds back)</option>
              </select>
            </div>
            <div>
              <label className={`text-[10px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Date</label>
              <input type="date" value={form.event_date}
                onChange={e => setForm({ ...form, event_date: e.target.value })} className={inputCls} />
            </div>
          </div>
          <div>
            <label className={`text-[10px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Description</label>
            <input value={form.description} onChange={e => setForm({ ...form, description: e.target.value })}
              placeholder="e.g. Rear bumper repair estimate" className={inputCls} />
          </div>
          <div>
            <label className={`text-[10px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>
              {form.kind === "repair" ? "Value restored ($)" : "Value lost ($)"}
            </label>
            <input type="number" step="0.01" min="0" value={form.value_impact}
              onChange={e => setForm({ ...form, value_impact: e.target.value })} className={inputCls} />
          </div>
          <button type="button" onClick={save} disabled={saving}
            className={`w-full py-2 rounded-xl text-sm font-semibold text-white disabled:opacity-60 ${
              form.kind === "repair" ? "bg-emerald-500 hover:bg-emerald-600" : "bg-rose-500 hover:bg-rose-600"
            }`}>
            {saving ? "Saving…" : form.kind === "repair" ? "Log repair" : "Log damage"}
          </button>
        </div>
        <div>
          <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-2`}>History</div>
          {loading ? (
            <div className={`text-xs ${theme.textSubtle}`}>Loading…</div>
          ) : events.length === 0 ? (
            <div className={`text-xs ${theme.textSubtle}`}>No damage or repairs logged yet.</div>
          ) : (
            <div className={`divide-y ${theme.divide} border ${theme.border} rounded-xl overflow-hidden`}>
              {events.map(e => {
                const isRepair = Number(e.valueImpact) < 0;
                return (
                  <div key={e.id} className="flex items-center gap-2 px-3 py-2">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm truncate">{e.description}</div>
                      <div className={`text-[10px] ${theme.textSubtle}`}>{e.eventDate}</div>
                    </div>
                    <div className={`text-sm font-semibold private-amount ${isRepair ? "text-emerald-500" : "text-rose-500"}`} tabIndex={0}>
                      {isRepair ? "+" : "−"}{fmt(Math.abs(Number(e.valueImpact)))}
                    </div>
                    <button type="button" onClick={() => remove(e)}
                      className={`text-[10px] ${theme.textSubtle} hover:text-rose-500`}>
                      Undo
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
}

// ─── AssetFormSheet ───────────────────────────────────────────────────
export function AssetFormSheet({ open, onClose, editing, theme, darkMode, toast, onSaved }) {
  const [form, setForm] = useState(() => defaultAssetForm());
  const [saving, setSaving] = useState(false);
  const [loanAccounts, setLoanAccounts] = useState([]);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  useEffect(() => {
    if (!open) return;
    // Load loan-type accounts the user could link.
    api.listEligibleAssetLoans().then(setLoanAccounts).catch(() => setLoanAccounts([]));
    if (editing) {
      setForm({
        name: editing.name || "", kind: editing.kind || "other",
        acquired_date: editing.acquiredDate?.slice(0, 10) || new Date().toISOString().slice(0, 10),
        acquired_value: String(editing.acquiredValue ?? ""),
        current_value: String(editing.currentValue ?? ""),
        salvage_value: String(editing.salvageValue ?? "0"),
        useful_life_years: String(editing.usefulLifeYears ?? ""),
        depreciation_method: editing.depreciationMethod || "none",
        declining_rate: String(editing.decliningRate ?? "20"),
        notes: editing.notes || "",
        loan_account_id: editing.loanAccountId ? String(editing.loanAccountId) : "",
      });
    } else {
      setForm(defaultAssetForm());
    }
  }, [open, editing]);

  const save = async () => {
    if (!form.name.trim() || !(Number(form.acquired_value) >= 0)) {
      toast?.("Name and acquired value required", "error"); return;
    }
    setSaving(true);
    try {
      const payload = {
        ...form,
        acquired_value: Number(form.acquired_value),
        current_value: form.current_value ? Number(form.current_value) : Number(form.acquired_value),
        salvage_value: Number(form.salvage_value) || 0,
        useful_life_years: Number(form.useful_life_years) || 0,
        declining_rate: Number(form.declining_rate) || 20,
        // Empty string = unlink (null), otherwise coerce to number.
        loan_account_id: form.loan_account_id === "" ? null : Number(form.loan_account_id),
      };
      if (editing) await api.updateAsset(editing.id, payload);
      else await api.createAsset(payload);
      toast?.(editing ? "Asset updated" : "Asset added", "success");
      onSaved();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSaving(false); }
  };

  return (
    <Sheet open={open} onClose={onClose} title={editing ? "Edit asset" : "Add asset"} theme={theme}>
      <div className="space-y-3">
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Name</label>
          <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })}
            placeholder="e.g. Honda Civic" className={inputCls} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Kind</label>
            <select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })} className={inputCls}>
              {ASSET_KINDS.map(k => <option key={k.code} value={k.code}>{k.label}</option>)}
            </select>
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Acquired date</label>
            <input type="date" value={form.acquired_date}
              onChange={e => setForm({ ...form, acquired_date: e.target.value })} className={inputCls} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Acquired value</label>
            <input type="number" step="0.01" value={form.acquired_value}
              onChange={e => setForm({ ...form, acquired_value: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Current value</label>
            <input type="number" step="0.01" value={form.current_value}
              onChange={e => setForm({ ...form, current_value: e.target.value })} className={inputCls} />
          </div>
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Value curve</label>
          <select value={form.depreciation_method}
            onChange={e => setForm({ ...form, depreciation_method: e.target.value })} className={inputCls}>
            <option value="none">None — value stays put until I change it</option>
            <option value="straight_line">Depreciate straight-line — drops evenly to salvage over N years</option>
            <option value="declining_balance">Depreciate declining balance — X% off the remaining value each year</option>
            <option value="appreciating">Appreciate — grows X% per year (real estate, art, collectibles)</option>
          </select>
        </div>
        {form.depreciation_method === "straight_line" && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Useful life (years)</label>
              <input type="number" step="0.5" value={form.useful_life_years}
                onChange={e => setForm({ ...form, useful_life_years: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Salvage value</label>
              <input type="number" step="0.01" value={form.salvage_value}
                onChange={e => setForm({ ...form, salvage_value: e.target.value })} className={inputCls} />
            </div>
          </div>
        )}
        {form.depreciation_method === "declining_balance" && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Rate (% per year)</label>
              <input type="number" step="0.5" value={form.declining_rate}
                onChange={e => setForm({ ...form, declining_rate: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Salvage value</label>
              <input type="number" step="0.01" value={form.salvage_value}
                onChange={e => setForm({ ...form, salvage_value: e.target.value })} className={inputCls} />
            </div>
          </div>
        )}
        {form.depreciation_method === "appreciating" && (
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Growth rate (% per year)</label>
            <input type="number" step="0.5" value={form.declining_rate}
              onChange={e => setForm({ ...form, declining_rate: e.target.value })}
              placeholder="5" className={inputCls} />
            <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
              National residential real estate has averaged ~3–5% nominal per year over the last century; art and collectibles are much noisier.
            </div>
          </div>
        )}
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Notes</label>
          <input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}
            className={inputCls} />
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>
            Loan on this asset (optional)
          </label>
          {loanAccounts.length === 0 ? (
            <div className={`text-[11px] ${theme.textSubtle} px-3 py-2 border ${theme.border} rounded-xl`}>
              No loan-type accounts yet. Add one under Accounts → Add Manual (Type: Loan) to link it here.
            </div>
          ) : (
            <select value={form.loan_account_id}
              onChange={e => setForm({ ...form, loan_account_id: e.target.value })} className={inputCls}>
              <option value="">Not linked</option>
              {loanAccounts.map(l => (
                <option key={l.id} value={l.id}>
                  {l.name}{l.institution ? ` · ${l.institution}` : ""} · owed {fmt(Math.abs(Number(l.balance) || 0))}
                </option>
              ))}
            </select>
          )}
          <div className={`text-[10px] ${theme.textSubtle} mt-1`}>
            Linking shows a per-asset net position (asset value − amount owed). Net worth math is unchanged — both sides were already counted.
          </div>
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>Cancel</button>
          <button type="button" onClick={save} disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {saving ? "Saving…" : editing ? "Save changes" : "Add asset"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

// ─── defaultAssetForm ─────────────────────────────────────────────────
export function defaultAssetForm() {
  return {
    name: "", kind: "vehicle",
    acquired_date: new Date().toISOString().slice(0, 10),
    acquired_value: "", current_value: "",
    salvage_value: "0", useful_life_years: "5",
    depreciation_method: "none", declining_rate: "20",
    notes: "",
    loan_account_id: "",
  };
}
