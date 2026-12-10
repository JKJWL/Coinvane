// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Settings feature — the Settings panel, plus every subcomponent it
// owns (and the Admin UsersPanel, which shares the same chrome). All
// extracted from App.jsx byte-for-byte; prop signatures unchanged.
//
// What lives here (in source order below):
//   TaxCategoriesPanel      — per-category IRS schedule mapper (Settings
//                             > Data). Owns TAX_SCHEDULES const.
//   CustomReportsPanel      — pivot report builder (Settings > Data).
//                             Owns REPORT_DIMS const.
//   ImportPreviewSheet      — QIF / OFX / MNY per-file-account mapping
//                             sheet. Called from SettingsPanel after a
//                             preview upload.
//   NotifRow                — notification-preference row used by
//                             SettingsPanel (module-scope to avoid
//                             focus-loss on keystroke in threshold
//                             inputs).
//   PDF_REPORTS (const)     — the 7-report catalog driving
//                             PdfExportDropdown.
//   BackupExportPanel       — .cvn full-instance backup export (Data).
//   BackupImportPanel       — .cvn restore (two-step: preview -> import).
//   PdfExportDropdown       — the "Export PDF" split-button menu.
//   UsersPanel              — admin tab (Shell renders it directly when
//                             the active tab is 'admin') AND lives inside
//                             SettingsPanel via SaveBar. Owns inline
//                             `Stat` helper.
//   MobileBanksSection      — the Banks & Accounts block shown inside
//                             SettingsPanel on mobile (desktop has the
//                             sidebar). Mounts PlaidLinkButton.
//   SaveBar                 — sticky "unsaved changes" ribbon used by
//                             UsersPanel and SettingsPanel.
//   PushDevicesPanel        — per-device push-subscription manager.
//   BiometricLockPanel      — FaceID / TouchID enrollment (mobile).
//   SettingsPanel           — the orchestrator. refreshAll kept for
//                             "Clear all my data" (nuclear). AssetsPanel
//                             mutations go through the narrow refreshers.
//   CreditInBudgetsToggle   — include-credit-card-swipes-in-category-
//                             budgets setting.
//   JointSharingSection     — owner-only joint-account sharing UI.
//
// Public exports: SettingsPanel, UsersPanel (both mounted by Shell).
// SaveBar is internal — both its callers are in this file now.

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowUpRight, Bell, Building2, Check, ChevronDown, CreditCard,
  DollarSign, Download, FileText, Lock, Mail, Pencil, Plus,
  RefreshCw, Settings as SettingsIcon, Shield, Smartphone, Trash2,
  Upload, Users, X,
} from "lucide-react";
import { useAuth } from "../hooks/useAuth.js";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import { useToast, ConfirmDialog } from "../components/overlays.jsx";
import {
  enablePush, disablePush, pushSupported, isIosSafariNotInstalled,
} from "../push.js";
import {
  enrollBiometric, unlockBiometric, webauthnSupported, biometricMethodName,
} from "../webauthn.js";
import { fmt } from "../utils/format.js";
import { Toggle } from "../components/primitives.jsx";
import { Sheet, useIsDesktop } from "../components/Sheet.jsx";
import { AssetsPanel } from "./assets.jsx";
import { PlaidLinkButton } from "../components/PlaidLinkButton.jsx";

// Day-of-week options for notification cadence (daily / weekly digest).
// Used inline by SettingsPanel's notification section.
const WEEK_DAYS = [
  { v: 0, label: "Sunday" }, { v: 1, label: "Monday" }, { v: 2, label: "Tuesday" },
  { v: 3, label: "Wednesday" }, { v: 4, label: "Thursday" },
  { v: 5, label: "Friday" }, { v: 6, label: "Saturday" },
];

// ─── Tax categories panel (Settings > Data) ───────────────────────────────────
// Compact per-category IRS Schedule mapper. Any category with a schedule
// set will have its transactions rolled into the year-end tax PDF for that
// schedule. Individual transactions can be flagged deductible separately
// via the detail sheet (they roll to Schedule A when no category schedule).
const TAX_SCHEDULES = [
  { code: "",  label: "— none —"  },
  { code: "A", label: "A · Itemized deductions" },
  { code: "B", label: "B · Interest & dividends" },
  { code: "C", label: "C · Business" },
  { code: "D", label: "D · Capital gains" },
  { code: "E", label: "E · Rental / royalty" },
];
function TaxCategoriesPanel({ theme, darkMode, toast }) {
  const [cats, setCats] = useState([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState(null);

  const load = useCallback(async () => {
    try { setCats(await api.getCategories()); }
    catch { toast?.("Failed to load categories", "error"); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const setSchedule = async (cat, code) => {
    setSavingId(cat.id);
    try {
      await api.updateCategory(cat.id, { tax_schedule: code || null });
      setCats(prev => prev.map(c => c.id === cat.id ? { ...c, taxSchedule: code || null } : c));
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSavingId(null); }
  };

  const setGroup = async (cat, name) => {
    setSavingId(cat.id);
    try {
      await api.updateCategory(cat.id, { group_name: name });
      setCats(prev => prev.map(c => c.id === cat.id ? { ...c, groupName: name || null } : c));
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSavingId(null); }
  };
  const setParent = async (cat, parentId) => {
    setSavingId(cat.id);
    try {
      await api.updateCategory(cat.id, { parent_id: parentId || null });
      setCats(prev => prev.map(c => c.id === cat.id ? { ...c, parentId: parentId || null } : c));
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setSavingId(null); }
  };

  return (
    <div className={`${theme.surface} border ${theme.border} rounded-2xl p-5 space-y-3`}>
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Categories</h3>
        <a href="#" onClick={e => { e.preventDefault(); api.exportTaxSummaryPDF(); }}
          className={`text-xs ${theme.textSubtle} hover:text-violet-500`}>
          Download year-to-date tax PDF
        </a>
      </div>
      <p className={`text-xs ${theme.textSubtle}`}>
        Schedule maps a category to an IRS bucket for the year-end tax PDF. Group rolls
        multiple categories into one line on the byCategory pie ("Groceries" + "Restaurants" → "Food")
        without affecting budgets or rules.
      </p>
      {loading ? (
        <div className={`text-xs ${theme.textSubtle}`}>Loading…</div>
      ) : (
        <div className={`rounded-2xl border ${theme.border} max-h-72 overflow-y-auto divide-y ${theme.divide}`}>
          {cats.map(c => (
            <div key={c.id} className="flex items-center gap-2 px-3 py-2">
              <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: c.color }} />
              <div className={`flex-1 text-sm font-medium truncate ${c.parentId ? "pl-3" : ""}`}>
                {c.parentId && <span className={theme.textSubtle}>↳ </span>}
                {c.name}
              </div>
              <select value={c.parentId || ""} disabled={savingId === c.id}
                onChange={e => setParent(c, Number(e.target.value) || null)}
                title="Parent category (makes this a subcategory)"
                className={`text-xs px-2 py-1 rounded-lg ${theme.inputBg} border ${theme.border} focus:outline-none focus:border-violet-500 max-w-[8rem]`}>
                <option value="">no parent</option>
                {cats.filter(x => x.id !== c.id && !x.parentId).map(x => (
                  <option key={x.id} value={x.id}>↳ {x.name}</option>
                ))}
              </select>
              <input placeholder="Group"
                defaultValue={c.groupName || ""}
                onBlur={e => { const v = e.target.value.trim(); if (v !== (c.groupName || "")) setGroup(c, v); }}
                className={`w-20 text-xs px-2 py-1 rounded-lg ${theme.inputBg} border ${theme.border} focus:outline-none focus:border-violet-500`} />
              <select value={c.taxSchedule || ""} disabled={savingId === c.id}
                onChange={e => setSchedule(c, e.target.value)}
                className={`text-xs px-2 py-1 rounded-lg ${theme.inputBg} border ${theme.border} focus:outline-none focus:border-violet-500`}>
                {TAX_SCHEDULES.map(s => (
                  <option key={s.code} value={s.code}>{s.label}</option>
                ))}
              </select>
            </div>
          ))}
          {cats.length === 0 && (
            <div className={`p-4 text-xs ${theme.textSubtle} text-center`}>
              No categories yet.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Custom Reports panel (Settings > Data) ───────────────────────────────────
// Pivot-style report builder: pick 1-2 dimensions, pick a measure, pick a
// side (all / expense / income), an optional date range, and hit Run. The
// server rolls the result up and returns a small table. Save-as-report
// bookmarks the current configuration for one-click re-runs.
const REPORT_DIMS = [
  { code: "category", label: "Category" },
  { code: "merchant", label: "Merchant" },
  { code: "account",  label: "Account" },
  { code: "month",    label: "Month" },
  { code: "year",     label: "Year" },
];
function CustomReportsPanel({ theme, darkMode, toast }) {
  const [config, setConfig] = useState({
    dimensions: ["category"], measure: "sum", side: "expense",
    from: "", to: "", credit: "exclude",
  });
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [saved, setSaved] = useState([]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");

  const loadSaved = useCallback(async () => {
    try { setSaved(await api.listSavedReports()); } catch {}
  }, []);
  useEffect(() => { loadSaved(); }, [loadSaved]);

  const run = async () => {
    setRunning(true);
    try { setResult(await api.runReport(config)); }
    catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setRunning(false); }
  };
  const saveConfig = async () => {
    if (!saveName.trim()) return;
    try {
      await api.saveReport(saveName.trim(), config);
      toast?.("Report saved", "success");
      setSaveOpen(false); setSaveName(""); loadSaved();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };
  const loadSavedReport = (r) => { setConfig(r.config); };
  const removeSaved = async (r) => {
    if (!window.confirm(`Delete saved report "${r.name}"?`)) return;
    try { await api.deleteSavedReport(r.id); loadSaved(); }
    catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const toggleDim = (d) => {
    const has = config.dimensions.includes(d);
    let next;
    if (has) next = config.dimensions.filter(x => x !== d);
    else if (config.dimensions.length >= 2) next = [config.dimensions[1], d];
    else next = [...config.dimensions, d];
    if (next.length === 0) next = ["category"];
    setConfig({ ...config, dimensions: next });
  };
  const chip = (active) =>
    `px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
      active
        ? "bg-violet-500 text-white border-violet-500"
        : `${theme.textSubtle} border ${theme.border} ${theme.hover}`
    }`;

  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  return (
    <div className={`${theme.surface} border ${theme.border} rounded-2xl p-5 space-y-3`}>
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Custom reports</h3>
        {saved.length > 0 && (
          <div className={`text-xs ${theme.textSubtle}`}>{saved.length} saved</div>
        )}
      </div>
      <p className={`text-xs ${theme.textSubtle}`}>
        Pivot-style report builder — pick up to two dimensions, choose a measure, and
        run against your transaction history. Save configurations to re-run instantly.
      </p>

      <div>
        <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5`}>Dimensions</div>
        <div className="flex flex-wrap gap-1.5">
          {REPORT_DIMS.map(d => (
            <button key={d.code} type="button" onClick={() => toggleDim(d.code)}
              className={chip(config.dimensions.includes(d.code))}>
              {d.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div>
          <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1`}>Measure</div>
          <select value={config.measure} onChange={e => setConfig({ ...config, measure: e.target.value })} className={inputCls}>
            <option value="sum">Sum ($)</option>
            <option value="count">Count</option>
            <option value="avg">Average ($)</option>
          </select>
        </div>
        <div>
          <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1`}>Side</div>
          <select value={config.side} onChange={e => setConfig({ ...config, side: e.target.value })} className={inputCls}>
            <option value="expense">Expenses</option>
            <option value="income">Income</option>
            <option value="all">All</option>
          </select>
        </div>
        <div>
          <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1`}>Credit cards</div>
          <select value={config.credit} onChange={e => setConfig({ ...config, credit: e.target.value })} className={inputCls}>
            <option value="exclude">Exclude</option>
            <option value="include">Include</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1`}>From</div>
          <input type="date" value={config.from} onChange={e => setConfig({ ...config, from: e.target.value })} className={inputCls} />
        </div>
        <div>
          <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1`}>To</div>
          <input type="date" value={config.to} onChange={e => setConfig({ ...config, to: e.target.value })} className={inputCls} />
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={run} disabled={running}
          className="px-3 py-2 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
          {running ? "Running…" : "Run report"}
        </button>
        <button type="button" onClick={() => setSaveOpen(v => !v)}
          className={`px-3 py-2 rounded-xl text-sm font-medium border ${theme.border} ${theme.surface}`}>
          Save configuration
        </button>
      </div>

      {saveOpen && (
        <div className={`rounded-xl border ${theme.border} p-3 flex gap-2 items-center`}>
          <input value={saveName} onChange={e => setSaveName(e.target.value)}
            placeholder="Name (e.g. Grocery spend by month)"
            className={inputCls} />
          <button type="button" onClick={saveConfig}
            className="px-3 py-2 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600">
            Save
          </button>
        </div>
      )}

      {saved.length > 0 && (
        <div className={`rounded-xl border ${theme.border} p-2 flex flex-wrap gap-1.5`}>
          {saved.map(r => (
            <div key={r.id} className={`flex items-center gap-1 rounded-full border ${theme.border} pl-2.5 pr-1 py-0.5 text-[11px]`}>
              <button type="button" onClick={() => loadSavedReport(r)}
                className="font-semibold hover:text-violet-500">
                {r.name}
              </button>
              <button type="button" onClick={() => removeSaved(r)}
                className={`p-0.5 rounded-full ${theme.textSubtle} hover:text-rose-500`}>
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {result && (
        <div className={`rounded-xl border ${theme.border} overflow-hidden`}>
          <div className={`px-3 py-2 text-[10px] font-semibold ${theme.textSubtle} uppercase tracking-wider ${darkMode ? "bg-slate-800" : "bg-slate-50"} flex items-center justify-between`}>
            <span>{result.rows.length} rows · {result.dims.join(" × ")} → {result.measure}</span>
            <span className="private-amount" tabIndex={0}>
              Total: {result.measure === "count" ? Math.round(result.total) : fmt(result.total)}
            </span>
          </div>
          <div className={`divide-y ${theme.divide} max-h-72 overflow-y-auto`}>
            {result.rows.length === 0 && (
              <div className={`p-4 text-xs ${theme.textSubtle} text-center`}>No rows.</div>
            )}
            {result.rows.map((r, i) => (
              <div key={i} className="flex items-center gap-3 px-3 py-2 text-xs">
                <div className="flex-1 min-w-0 truncate">
                  <span className="font-medium">{r.dim1}</span>
                  {r.dim2 !== undefined && (
                    <> <span className={theme.textSubtle}> · </span> <span>{r.dim2}</span></>
                  )}
                </div>
                <div className="text-right font-semibold private-amount" tabIndex={0}>
                  {result.measure === "count" ? Math.round(r.value) : fmt(r.value)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Import preview sheet ─────────────────────────────────────────────────────
// Per-file-account mapping UI for QIF / OFX / MNY imports. The parser returns
// a `preview` with one row per discovered file-account; this sheet lets the
// user pick create-new / map-to-existing / skip for each, then feeds the
// decisions back via onConfirm(decisions) to the actual import call.
// Called from SettingsPanel (the Data section).
function ImportPreviewSheet({ open, preview, accounts, theme, darkMode, onClose, onConfirm }) {
  const [decisions, setDecisions] = useState({});
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  useEffect(() => {
    if (!open || !preview?.accounts) return;
    // Seed defaults: for every named file-account, pre-select "create new"
    // with the file's name as the prefilled account name. Unnamed buckets
    // default to skip because the user hasn't been told what those are
    // yet — they can flip to "existing" or "create" from the sheet.
    const seed = {};
    for (const a of preview.accounts) {
      const key = a.name || "__unnamed__";
      seed[key] = a.name
        ? { action: "create", name: a.name, type: "cash" }
        : { action: "skip" };
    }
    setDecisions(seed);
  }, [open, preview]);

  if (!open || !preview) return null;
  const list = preview.accounts || [];

  const update = (key, patch) => {
    setDecisions(d => ({ ...d, [key]: { ...(d[key] || {}), ...patch } }));
  };

  const readyToSubmit = list.every(a => {
    const key = a.name || "__unnamed__";
    const d = decisions[key];
    if (!d) return false;
    if (d.action === "create") return !!d.name?.trim();
    if (d.action === "existing") return !!d.account_id;
    return true;
  });

  return (
    <Sheet open={open} onClose={onClose}
      title={`Import ${preview.format?.toUpperCase() || ""} — map ${list.length} account${list.length === 1 ? "" : "s"}`}
      theme={theme}>
      <div className="space-y-4">
        <div className={`text-xs ${theme.textSubtle}`}>
          {preview.totalTxns} transaction{preview.totalTxns === 1 ? "" : "s"} across {list.length} account{list.length === 1 ? "" : "s"}. Choose what to do with each.
        </div>
        {list.map((a) => {
          const key = a.name || "__unnamed__";
          const d = decisions[key] || {};
          return (
            <div key={key} className={`border ${theme.border} rounded-xl p-3 space-y-2`}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold truncate">
                    {a.name || <span className={theme.textSubtle}>(unnamed / no account in file)</span>}
                  </div>
                  <div className={`text-[10px] ${theme.textSubtle}`}>
                    {a.txnCount} txn · {a.firstDate} → {a.lastDate}
                    {a.sampleMerchants?.length > 0 && (
                      <> · e.g. {a.sampleMerchants.slice(0, 3).join(", ")}</>
                    )}
                  </div>
                </div>
              </div>
              <div className={`flex items-center gap-1 p-0.5 rounded-full ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
                {["create", "existing", "skip"].map(action => (
                  <button key={action} type="button"
                    onClick={() => update(key, { action })}
                    className={`flex-1 px-2 py-1 rounded-full text-[11px] font-semibold ${
                      d.action === action ? "bg-violet-500 text-white" : theme.textMuted
                    }`}>
                    {action === "create" ? "Create new" : action === "existing" ? "Map to existing" : "Skip"}
                  </button>
                ))}
              </div>
              {d.action === "create" && (
                <div className="grid grid-cols-3 gap-2">
                  <input className={`col-span-2 ${inputCls}`}
                    value={d.name || ""} placeholder="Account name"
                    onChange={e => update(key, { name: e.target.value })} />
                  <select className={inputCls}
                    value={d.type || "cash"}
                    onChange={e => update(key, { type: e.target.value })}>
                    <option value="cash">Cash</option>
                    <option value="credit">Credit</option>
                    <option value="investment">Investment</option>
                    <option value="loan">Loan</option>
                  </select>
                </div>
              )}
              {d.action === "existing" && (
                <select className={inputCls}
                  value={d.account_id || ""}
                  onChange={e => update(key, { account_id: Number(e.target.value) || null })}>
                  <option value="">— pick an account —</option>
                  {accounts.map(x => (
                    <option key={x.id} value={x.id}>
                      {x.name}{x.institution ? ` · ${x.institution}` : ""}
                    </option>
                  ))}
                </select>
              )}
            </div>
          );
        })}
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>
            Cancel
          </button>
          <button type="button" disabled={!readyToSubmit}
            onClick={() => onConfirm(decisions)}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-40">
            Import
          </button>
        </div>
      </div>
    </Sheet>
  );
}

// Notification-preference row in SettingsPanel. Same rationale as
// PaystubSection — extracted from inline to prevent focus-loss on
// keystroke in the threshold inputs some rows expose via children.
function NotifRow({ theme, darkMode, emailOn, label, hint, checked, onToggle, children }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium">{label}</div>
          {hint && <div className={`text-xs ${theme.textSubtle} mt-0.5`}>{hint}</div>}
        </div>
        <Toggle checked={checked} onChange={onToggle} disabled={!emailOn} darkMode={darkMode} />
      </div>
      {checked && emailOn && children && <div className="pl-1">{children}</div>}
    </div>
  );
}

// ─── PDF Export Dropdown ─────────────────────────────────────────────────────
// Replaces the old single "Export full report" button. Click to open a
// menu, pick which report to build. Closes on outside click or escape.
const PDF_REPORTS = [
  { id: "full",       label: "Full report",                filename: "coinvane-export.pdf",       download: (api) => api.exportFullPDF() },
  { id: "monthly",    label: "Monthly summary",            filename: "coinvane-monthly.pdf",      download: (api) => api.exportMonthlyPDF() },
  { id: "yoy",        label: "Year-over-year categories",  filename: "coinvane-yoy.pdf",          download: (api) => api.exportCategoryYoyPDF() },
  { id: "budgets",    label: "Budget performance",         filename: "coinvane-budgets.pdf",      download: (api) => api.exportBudgetsPDF() },
  { id: "billsloans", label: "Bills & loans summary",      filename: "coinvane-bills-loans.pdf",  download: (api) => api.exportBillsLoansPDF() },
  { id: "tax",        label: "Tax summary (year-end)",     filename: "coinvane-tax-summary.pdf",  download: (api) => api.exportTaxSummaryPDF() },
  { id: "register",   label: "Register (plain print)",     filename: "coinvane-register.pdf",     download: (api) => api.exportRegisterPDF() },
];
// Full-instance .cvn backup panel — collapsed by default; expands to a
// passphrase input (optional). Empty passphrase = plaintext ZIP; any
// text = AES-256-GCM at rest with a PBKDF2-derived key. The file is
// downloaded directly by the browser — no server-side staging.
function BackupExportPanel({ theme, darkMode, toast }) {
  const [open, setOpen] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const run = async () => {
    setErr("");
    if (passphrase && passphrase !== confirmPass) {
      setErr("Passphrases don't match.");
      return;
    }
    if (passphrase && passphrase.length < 8) {
      setErr("Use at least 8 characters for the passphrase.");
      return;
    }
    setBusy(true);
    try {
      const r = await api.exportCvn(passphrase || null);
      toast?.(`Backup saved: ${r.filename} (${Math.round(r.bytes / 1024)} KB)`, "success");
      setOpen(false); setPassphrase(""); setConfirmPass("");
    } catch (e) {
      setErr(e.message || "Export failed");
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <motion.button whileTap={{ scale: 0.97 }} type="button"
        onClick={() => setOpen(true)}
        className={`text-sm font-semibold px-3 py-2 rounded-xl ${darkMode ? "bg-violet-500/15 text-violet-300 border border-violet-500/30" : "bg-violet-50 text-violet-700 border border-violet-200"}`}>
        Download .cvn backup
      </motion.button>
    );
  }
  return (
    <div className={`p-3 rounded-xl border ${theme.border} ${theme.surface} space-y-2`}>
      <div>
        <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1`}>
          Passphrase (optional)
        </label>
        <input type="password" value={passphrase} disabled={busy}
          onChange={e => setPassphrase(e.target.value)}
          placeholder="Leave blank for unencrypted backup"
          className={`w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`} />
        <div className={`text-[11px] ${theme.textSubtle} mt-1 leading-relaxed`}>
          If provided: AES-256-GCM encryption with a PBKDF2-derived key. You'll need this same passphrase to restore. There is <strong>no recovery</strong> if forgotten. Empty = plaintext ZIP (still portable, but sensitive if the file leaks).
        </div>
      </div>
      {passphrase && (
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1`}>
            Confirm passphrase
          </label>
          <input type="password" value={confirmPass} disabled={busy}
            onChange={e => setConfirmPass(e.target.value)}
            className={`w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`} />
        </div>
      )}
      {err && (
        <div className={`text-xs px-2 py-1.5 rounded-lg ${darkMode ? "bg-rose-500/15 text-rose-300 border border-rose-500/30" : "bg-rose-50 text-rose-700 border border-rose-200"}`}>
          {err}
        </div>
      )}
      <div className="flex gap-2 pt-1">
        <button type="button" onClick={() => { setOpen(false); setPassphrase(""); setConfirmPass(""); setErr(""); }}
          disabled={busy}
          className={`flex-1 py-2 rounded-xl text-sm ${theme.textSubtle} hover:bg-slate-500/5 disabled:opacity-60`}>
          Cancel
        </button>
        <button type="button" onClick={run} disabled={busy}
          className="flex-1 py-2 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
          {busy ? "Building…" : "Download"}
        </button>
      </div>
    </div>
  );
}

// Full-instance .cvn RESTORE panel. Two-step: preview -> confirm.
// Preview validates the file (parses ZIP, verifies checksum, decrypts
// if encrypted, checks passphrase) and shows the user WHAT will
// import. Only after they hit Restore do we actually insert. Blocks
// on a non-empty target with a link to Clear all data.
function BackupImportPanel({ theme, darkMode, toast }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState(null);
  const [passphrase, setPassphrase] = useState("");
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(null); // {imported: {...}}

  const reset = () => {
    setOpen(false); setFile(null); setPassphrase("");
    setPreview(null); setErr(""); setDone(null);
  };

  const runPreview = async () => {
    setErr(""); setPreview(null);
    if (!file) { setErr("Pick a .cvn file first."); return; }
    setBusy(true);
    try {
      const p = await api.previewCvnImport(file, passphrase || null);
      setPreview(p);
    } catch (e) { setErr(e.message || "Preview failed"); }
    finally { setBusy(false); }
  };

  const runImport = async () => {
    setErr("");
    setBusy(true);
    try {
      const r = await api.importCvn(file, passphrase || null);
      setDone(r);
    } catch (e) { setErr(e.message || "Import failed"); }
    finally { setBusy(false); }
  };

  if (!open) {
    return (
      <motion.button whileTap={{ scale: 0.97 }} type="button"
        onClick={() => setOpen(true)}
        className={`text-sm font-semibold px-3 py-2 rounded-xl ${theme.surface} border ${theme.border}`}>
        Restore from .cvn backup…
      </motion.button>
    );
  }
  if (done) {
    // Sum imported counts for a headline number.
    const totals = done.imported || {};
    const grand = Object.values(totals).reduce((a, b) => a + Number(b || 0), 0);
    return (
      <div className={`p-3 rounded-xl border ${theme.border} ${darkMode ? "bg-emerald-500/10 border-emerald-500/30" : "bg-emerald-50 border-emerald-200"} space-y-2`}>
        <div className="text-sm font-semibold text-emerald-700">Backup restored — {grand} rows imported.</div>
        <div className="text-xs text-emerald-800 grid grid-cols-2 gap-x-4 gap-y-0.5">
          {Object.entries(totals).map(([k, v]) => (
            <div key={k}><span className="font-mono">{v}</span> {k}</div>
          ))}
        </div>
        <div className="text-[11px] text-emerald-800 pt-1">
          Refresh the page to see the imported data across the app.
        </div>
        <button type="button" onClick={() => window.location.reload()}
          className="text-xs font-semibold text-emerald-700 underline hover:no-underline">
          Reload now
        </button>
      </div>
    );
  }
  return (
    <div className={`p-3 rounded-xl border ${theme.border} ${theme.surface} space-y-2`}>
      <div className="text-sm font-semibold">Restore from .cvn</div>
      <div className={`text-xs ${theme.textSubtle} leading-relaxed`}>
        Refuses to run unless your account is empty of data (categories are exempt — seeded defaults stay). Use <em>Clear all data</em> in Danger Zone if you need to start over. Your login, permissions, and settings stay untouched.
      </div>
      <div>
        <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1`}>Backup file</label>
        <input type="file" accept=".cvn,application/x-coinvane-export,application/zip"
          disabled={busy}
          onChange={e => { setFile(e.target.files?.[0] || null); setPreview(null); setErr(""); }}
          className="text-xs w-full" />
      </div>
      <div>
        <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1`}>Passphrase (only if the backup was encrypted)</label>
        <input type="password" value={passphrase} disabled={busy}
          onChange={e => setPassphrase(e.target.value)}
          placeholder="Leave blank for unencrypted backups"
          className={`w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`} />
      </div>
      {err && (
        <div className={`text-xs px-2 py-1.5 rounded-lg ${darkMode ? "bg-rose-500/15 text-rose-300 border border-rose-500/30" : "bg-rose-50 text-rose-700 border border-rose-200"}`}>
          {err}
        </div>
      )}
      {preview && (
        <div className={`text-xs px-2 py-2 rounded-lg border ${theme.border}`}>
          <div className={`font-semibold ${theme.textMuted}`}>Ready to restore:</div>
          <div className={`grid grid-cols-2 gap-x-3 gap-y-0.5 mt-1 ${theme.textMuted}`}>
            {Object.entries(preview.stats || {}).filter(([k]) => k !== "transactionsDateRange").map(([k, v]) => (
              <div key={k}><span className="font-mono">{v}</span> {k}</div>
            ))}
          </div>
          {preview.stats?.transactionsDateRange && (
            <div className={`text-[11px] mt-1 ${theme.textSubtle}`}>
              Transactions: {preview.stats.transactionsDateRange.from} → {preview.stats.transactionsDateRange.to}
            </div>
          )}
          <div className={`text-[11px] mt-1 ${theme.textSubtle}`}>
            Attachments: {preview.manifest?.attachmentCount || 0} · Encrypted: {preview.manifest?.encrypted ? "yes" : "no"}
          </div>
          {!preview.targetEmpty && (
            <div className={`text-[11px] mt-2 px-2 py-1.5 rounded-lg ${darkMode ? "bg-rose-500/15 text-rose-300" : "bg-rose-50 text-rose-700"}`}>
              Blocked: your account has {preview.blockedByCount} row(s) in <span className="font-mono">{preview.blockedByTable}</span>. Clear all data first.
            </div>
          )}
        </div>
      )}
      <div className="flex gap-2 pt-1">
        <button type="button" onClick={reset} disabled={busy}
          className={`flex-1 py-2 rounded-xl text-sm ${theme.textSubtle} hover:bg-slate-500/5 disabled:opacity-60`}>
          Cancel
        </button>
        {!preview ? (
          <button type="button" onClick={runPreview} disabled={busy || !file}
            className="flex-1 py-2 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {busy ? "Checking…" : "Preview"}
          </button>
        ) : (
          <button type="button" onClick={runImport}
            disabled={busy || !preview.targetEmpty}
            className="flex-1 py-2 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {busy ? "Restoring…" : "Restore"}
          </button>
        )}
      </div>
    </div>
  );
}

function PdfExportDropdown({ exportingPdf, setExportingPdf, theme, darkMode, toast }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onClick = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", onClick);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const runReport = async (r) => {
    setOpen(false);
    setExportingPdf(true);
    try { await r.download(api); toast?.(`${r.label} downloaded`, "success"); }
    catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setExportingPdf(false); }
  };
  return (
    <div className="relative" ref={ref}>
      <motion.button whileTap={{ scale: 0.97 }} type="button" disabled={exportingPdf}
        onClick={() => setOpen(v => !v)}
        className={`text-sm font-medium ${theme.surface} border ${theme.border} px-3 py-2 rounded-xl disabled:opacity-60 flex items-center gap-1`}>
        {exportingPdf ? "Building…" : "Export report (PDF)"}
        <ChevronDown className="w-3.5 h-3.5" />
      </motion.button>
      {open && (
        <div className={`absolute right-0 top-full mt-1 z-30 min-w-56 ${theme.surface} border ${theme.border} rounded-xl shadow-lg overflow-hidden`}>
          {PDF_REPORTS.map(r => (
            <button key={r.id} type="button" onClick={() => runReport(r)}
              className={`w-full text-left px-3 py-2 text-sm ${theme.hover} transition-colors`}>
              {r.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Users Panel ──────────────────────────────────────────────────────────────
function UsersPanel({ currentUser, theme, darkMode, toast }) {
  const isDesktop = useIsDesktop();
  const [users, setUsers] = useState([]);
  const [toRemove, setToRemove] = useState(null); // user pending delete
  const [removing, setRemoving] = useState(false);
  // Admin extras
  const [info, setInfo] = useState(null);
  const [syncMin, setSyncMin] = useState("");
  const [origSyncMin, setOrigSyncMin] = useState("");
  const [allowText, setAllowText] = useState("");
  const [origAllowText, setOrigAllowText] = useState("");
  // Broadcast composer + list (D4) + Plaid account counts (D5)
  const [broadcasts, setBroadcasts] = useState([]);
  const [bcDraft, setBcDraft] = useState({ message: "", severity: "info", expires_at: "" });
  const [bcSaving, setBcSaving] = useState(false);
  const [plaidCounts, setPlaidCounts] = useState(null);
  // Pending role changes — keyed by user id. Empty when nothing pending.
  // Cleared after a successful save so the dropdown reflects fresh state.
  const [roleChanges, setRoleChanges] = useState({});
  const [audit, setAudit] = useState([]);
  const [cleanupDays, setCleanupDays] = useState(30);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [confirmRoleChanges, setConfirmRoleChanges] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    try { setUsers(await api.listUsers()); } catch {}
  };
  const loadAdmin = async () => {
    try {
      const [i, s, a, al, bcs, pc] = await Promise.all([
        api.adminInfo(),
        api.adminGetSyncInterval(),
        api.adminGetAllowlist(),
        api.adminGetAudit(),
        api.adminListBroadcasts().catch(() => []),
        api.adminPlaidAccountCounts().catch(() => null),
      ]);
      setInfo(i);
      const sm = String(s.minutes);
      setSyncMin(sm); setOrigSyncMin(sm);
      const at = (a.emails || []).join("\n");
      setAllowText(at); setOrigAllowText(at);
      setAudit(al);
      setBroadcasts(Array.isArray(bcs) ? bcs : []);
      setPlaidCounts(pc);
    } catch (e) { /* swallow — non-admin will 403 elsewhere */ }
  };
  const reloadBroadcasts = async () => {
    try { setBroadcasts(await api.adminListBroadcasts()); }
    catch { /* no-op */ }
  };
  const submitBroadcast = async () => {
    const msg = (bcDraft.message || "").trim();
    if (!msg) { toast?.("Message required", "error"); return; }
    setBcSaving(true);
    try {
      await api.adminCreateBroadcast({
        message: msg,
        severity: bcDraft.severity,
        expires_at: bcDraft.expires_at || null,
      });
      setBcDraft({ message: "", severity: "info", expires_at: "" });
      await reloadBroadcasts();
      toast?.("Broadcast published", "success");
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setBcSaving(false); }
  };
  const archiveBroadcast = async (id) => {
    try {
      await api.adminArchiveBroadcast(id);
      await reloadBroadcasts();
      toast?.("Archived", "success");
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };
  const isOwner = currentUser.role === "owner";
  const isAdminish = isOwner || currentUser.role === "admin";
  useEffect(() => { load(); if (isAdminish) loadAdmin(); }, []);

  if (!isAdminish) {
    return (
      <div className={`${theme.surface} rounded-2xl border ${theme.border} p-6 text-sm ${theme.textSubtle}`}>
        Admin access required to manage users.
      </div>
    );
  }

  // Permission: can the current user delete the given target row?
  // Mirrors the server-side rules in DELETE /auth/users/:id.
  const canDelete = (u) => {
    if (u.id === currentUser.id) return false;
    if (u.role === "owner") return false;
    if (u.role === "admin" && !isOwner) return false;
    return true;
  };
  // Permission: can the current user change the given target's role?
  // Owner-only, target must not be self or another owner.
  const canChangeRole = (u) => isOwner && u.id !== currentUser.id && u.role !== "owner";

  // Stage a role change locally — does NOT hit the API. The change is
  // applied when the user clicks Save and confirms the dialog. Setting the
  // dropdown back to the user's current role removes the pending entry so
  // dirty stays accurate.
  const stageRoleChange = (u, newRole) => {
    if (!canChangeRole(u)) return;
    setRoleChanges(prev => {
      const next = { ...prev };
      if (newRole === u.role) delete next[u.id];
      else next[u.id] = newRole;
      return next;
    });
  };
  // Effective role shown in the dropdown — pending change beats the server
  // value until save lands.
  const effectiveRole = (u) =>
    roleChanges[u.id] !== undefined ? roleChanges[u.id] : u.role;

  // Pretty role labels used in the confirmation dialog.
  const roleLabel = (r) => r === "user" ? "member" : r;

  // Dirty when any of the three things differ from their server snapshot.
  const dirty =
    syncMin !== origSyncMin
    || allowText !== origAllowText
    || Object.keys(roleChanges).length > 0;

  // Hitting the save bar's Save button. If there are role changes we open
  // the confirmation dialog first; everything else flows through commitSave.
  const onSaveClick = () => {
    if (Object.keys(roleChanges).length > 0) {
      setConfirmRoleChanges(true);
      return;
    }
    commitSave();
  };

  const commitSave = async () => {
    setConfirmRoleChanges(false);
    setSaving(true);
    try {
      // Role changes first — they're the most consequential.
      for (const [uid, newRole] of Object.entries(roleChanges)) {
        const u = users.find(x => x.id === Number(uid));
        await api.updateUserRole(Number(uid), newRole);
        if (u) toast?.(`${u.name || u.email} is now ${roleLabel(newRole)}`, "success");
      }
      // Sync interval (owner-only — the server enforces it too).
      if (syncMin !== origSyncMin) {
        const n = Math.round(Number(syncMin));
        if (!Number.isFinite(n) || n < 1) throw new Error("Sync interval must be a positive number");
        await api.adminSetSyncInterval(n);
        setOrigSyncMin(String(n));
      }
      // Allowlist.
      if (allowText !== origAllowText) {
        const emails = allowText.split(/[,\n]+/).map(s => s.trim()).filter(Boolean);
        const r = await api.adminSetAllowlist(emails);
        const at = (r.emails || []).join("\n");
        setAllowText(at); setOrigAllowText(at);
      }
      setRoleChanges({});
      // Reload users so the dropdown reflects the new server-side roles.
      await load();
      // Refresh audit log so the new major entries appear.
      try { setAudit(await api.adminGetAudit()); } catch {}
      toast?.("Changes saved", "success");
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally { setSaving(false); }
  };

  // Friendly message for the role-change confirm dialog.
  // For a single change: matches the wording you asked for.
  // For multiple: a compact list with one shared confirm.
  const roleChangeMessage = useMemo(() => {
    const entries = Object.entries(roleChanges).map(([uid, newRole]) => {
      const u = users.find(x => x.id === Number(uid));
      return u ? { name: u.name || u.email, oldRole: u.role, newRole } : null;
    }).filter(Boolean);
    if (entries.length === 0) return "";
    if (entries.length === 1) {
      const e = entries[0];
      const action = e.newRole === "admin" ? "promote" : "demote";
      return `You are about to ${action} this "${roleLabel(e.oldRole)}" to "${roleLabel(e.newRole)}", are you sure you wish to do this?`;
    }
    return `You are about to make ${entries.length} role changes:\n\n${
      entries.map(e => `• ${e.name}: ${roleLabel(e.oldRole)} → ${roleLabel(e.newRole)}`).join("\n")
    }\n\nAre you sure you wish to do this?`;
  }, [roleChanges, users]);

  const performRemove = async () => {
    if (!toRemove) return;
    setRemoving(true);
    try {
      await api.deleteUser(toRemove.id);
      toast?.(`Removed ${toRemove.name || toRemove.email}`, "success");
      setToRemove(null);
      load();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally {
      setRemoving(false);
    }
  };

  // Notification cleanup is its own destructive action (not a settings
  // change), so it goes through a confirm dialog rather than the save bar.
  const runCleanup = async () => {
    setConfirmCleanup(false);
    setCleanupBusy(true);
    try {
      const r = await api.adminCleanupNotifications(cleanupDays);
      toast?.(`Deleted ${r.deleted} notification${r.deleted === 1 ? "" : "s"}`, "success");
      // The cleanup is audited as a major event — refresh the log so it
      // surfaces immediately.
      try { setAudit(await api.adminGetAudit()); } catch {}
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setCleanupBusy(false); }
  };

  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  const Stat = ({ label, value }) => (
    <div className={`px-3 py-2 rounded-lg ${darkMode ? "bg-slate-800/60" : "bg-slate-50"} flex items-center justify-between gap-2`}>
      <span className={`text-xs ${theme.textSubtle}`}>{label}</span>
      <span className="text-xs font-semibold">{value}</span>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Sticky save bar appears whenever a non-destructive change is
          pending (sync interval, allowlist, role staging). Destructive
          actions (delete user, cleanup notifications) go through their
          own ConfirmDialog and aren't tracked here. */}
      <SaveBar dirty={dirty} saving={saving} onSave={onSaveClick} theme={theme} darkMode={darkMode} />

      {/* ── App info ── */}
      {info && (
        <div className={`${theme.surface} rounded-2xl border ${theme.border} p-5`}>
          <h3 className="font-semibold mb-3">App info</h3>
          {/* Test email button moved to the Members section — per-row
              Mail icon lets the owner target a specific user. */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <Stat label="Plaid env"      value={info.plaidEnvironment} />
            <Stat label="Email enabled"  value={info.emailEnabled ? "yes" : "no"} />
            <Stat label="SMTP host"      value={info.smtpHost || "—"} />
            <Stat label="Signup mode"    value={info.signupMode} />
            <Stat label="Node env"       value={info.nodeEnv} />
            <Stat label="Users"          value={info.stats?.users ?? "?"} />
            <Stat label="Accounts"       value={info.stats?.accounts ?? "?"} />
            <Stat label="Transactions"   value={info.stats?.transactions ?? "?"} />
            <Stat label="Notifications"  value={info.stats?.notifications ?? "?"} />
          </div>
        </div>
      )}

      {/* ── Sync interval (owner edits, admin reads) ── */}
      <div className={`${theme.surface} rounded-2xl border ${theme.border} p-5 space-y-2`}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-semibold">Plaid sync interval</h3>
          {!isOwner && <span className={`text-[10px] ${theme.textSubtle}`}>Owner only</span>}
        </div>
        <div className={`text-xs ${theme.textSubtle}`}>
          How often the worker re-syncs every Plaid item. Saved value takes effect on the next worker restart.
        </div>
        <div className="flex items-center gap-2">
          <input type="text" inputMode="numeric" pattern="[0-9]*"
            className={`${inputCls} max-w-[8rem] ${!isOwner ? "opacity-60" : ""}`} value={syncMin}
            disabled={!isOwner}
            onChange={e => setSyncMin(e.target.value.replace(/[^\d]/g, ""))} />
          <span className={`text-xs ${theme.textSubtle}`}>minutes</span>
        </div>
      </div>

      {/* ── Allowlist editor (owner edits, admin reads) ── */}
      <div className={`${theme.surface} rounded-2xl border ${theme.border} p-5 space-y-2`}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-semibold">Email allowlist</h3>
          {!isOwner && <span className={`text-[10px] ${theme.textSubtle}`}>Owner only</span>}
        </div>
        <div className={`text-xs ${theme.textSubtle}`}>
          One email per line. Only addresses on this list can sign in via Google.
          Empty list = no restriction (not recommended in production).
        </div>
        <textarea rows={5} disabled={!isOwner}
          className={`${inputCls} font-mono text-xs leading-relaxed ${!isOwner ? "opacity-60" : ""}`}
          value={allowText} onChange={e => setAllowText(e.target.value)}
          placeholder="jane@example.com&#10;john@example.com" />
      </div>

      {/* ── Members ── */}
      <div className={`${theme.surface} rounded-2xl border ${theme.border} p-5`}>
        <h3 className="font-semibold mb-3">Members ({users.length})</h3>
        <div className="space-y-0.5">
          {users.map(u => {
            // Per-role pill style. Owner = gold, Admin = violet, Member = slate.
            const rolePill = u.role === "owner"
              ? (darkMode ? "bg-amber-500/20 text-amber-300" : "bg-amber-100 text-amber-700")
              : u.role === "admin"
                ? (darkMode ? "bg-violet-500/20 text-violet-400" : "bg-violet-100 text-violet-700")
                : `${darkMode ? "bg-slate-800" : "bg-slate-100"} ${theme.textMuted}`;
            const showRoleSelect = canChangeRole(u);
            return (
              <div key={u.id} className={`flex items-center justify-between py-2.5 border-b ${theme.border} last:border-0`}>
                <div className="flex items-center gap-3 min-w-0">
                  {u.picture ? (
                    <img src={u.picture} alt="" className="w-9 h-9 rounded-full flex-shrink-0" />
                  ) : (
                    <div className="w-9 h-9 rounded-full bg-gradient-to-br from-violet-400 to-violet-600 flex items-center justify-center text-white font-semibold text-sm flex-shrink-0">
                      {(u.name || u.email)[0].toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="font-medium text-sm truncate">
                      {u.name || u.email}
                      {u.id === currentUser.id && (
                        <span className={`text-[10px] ml-1.5 ${theme.textSubtle}`}>(you)</span>
                      )}
                    </div>
                    <div className={`text-xs ${theme.textSubtle} truncate`}>{u.email} · {u.accountCount} accounts</div>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {showRoleSelect ? (
                    // Owner: change Member ⇄ Admin via dropdown. "Owner" is
                    // intentionally NOT an option — single-owner instance.
                    // Selecting a new value stages it; the actual API call
                    // fires from the sticky save bar after confirmation.
                    <select
                      value={effectiveRole(u)}
                      onChange={(e) => stageRoleChange(u, e.target.value)}
                      className={`text-xs px-2 py-1 rounded-full font-medium border ${
                        roleChanges[u.id] !== undefined
                          ? (darkMode ? "border-violet-500 bg-violet-500/10" : "border-violet-500 bg-violet-50")
                          : `${theme.border} ${theme.surface}`
                      } focus:outline-none focus:border-violet-500`}>
                      <option value="user">Member</option>
                      <option value="admin">Admin</option>
                    </select>
                  ) : (
                    <span className={`text-xs px-2 py-1 rounded-full font-medium flex items-center gap-1 capitalize ${rolePill}`}>
                      {u.role === "owner" && <Shield className="w-3 h-3" />}
                      {u.role === "admin" && <Shield className="w-3 h-3" />}
                      {u.role === "user" ? "Member" : u.role}
                    </span>
                  )}
                  {isOwner && info?.emailEnabled && (
                    <button
                      onClick={async () => {
                        try {
                          const r = await api.sendUserTestEmail(u.id);
                          toast?.(`Test email sent to ${r.sentTo}`, "success");
                        } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
                      }}
                      title={`Send test email to ${u.email}`}>
                      <Mail className={`w-4 h-4 ${theme.textSubtle} hover:text-violet-500 transition-colors`} />
                    </button>
                  )}
                  {isOwner && isDesktop && info?.pushEnabled && (
                    <button
                      onClick={async () => {
                        try {
                          const r = await api.sendUserTestPush(u.id);
                          toast?.(`Test push sent to ${r.sent} device${r.sent === 1 ? "" : "s"} for ${r.sentTo}`, "success");
                        } catch (e) { toast?.("Push failed: " + (e.message || ""), "error"); }
                      }}
                      title={`Send test push to ${u.email}`}>
                      <Bell className={`w-4 h-4 ${theme.textSubtle} hover:text-violet-500 transition-colors`} />
                    </button>
                  )}
                  {canDelete(u) && (
                    <button onClick={() => setToRemove(u)} title={u.role === "admin" ? "Remove admin" : "Remove member"}>
                      <Trash2 className={`w-4 h-4 ${theme.textSubtle} hover:text-rose-500 transition-colors`} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {!isOwner && (
          <div className={`text-[11px] ${theme.textSubtle} mt-3`}>
            Admins can only remove members. Removing or promoting admins is reserved to the owner.
          </div>
        )}
      </div>

      {/* ── Notification cleanup ── */}
      <div className={`${theme.surface} rounded-2xl border ${theme.border} p-5 space-y-2`}>
        <h3 className="font-semibold">Clear old notifications</h3>
        <div className={`text-xs ${theme.textSubtle}`}>
          Permanently delete in-app notifications older than the threshold.
        </div>
        <div className="flex items-center gap-2">
          <span className={`text-xs ${theme.textSubtle}`}>Older than</span>
          <input type="text" inputMode="numeric" pattern="[0-9]*"
            className={`${inputCls} max-w-[6rem]`} value={cleanupDays}
            onChange={e => setCleanupDays(e.target.value.replace(/[^\d]/g, ""))} />
          <span className={`text-xs ${theme.textSubtle}`}>days</span>
          <motion.button whileTap={{ scale: 0.97 }} type="button" disabled={cleanupBusy}
            onClick={() => setConfirmCleanup(true)}
            className={`px-3 py-2 rounded-xl text-sm font-semibold ${darkMode ? "bg-rose-500/15 text-rose-300 border border-rose-500/30" : "bg-rose-50 text-rose-700 border border-rose-200"} disabled:opacity-60`}>
            {cleanupBusy ? "Working…" : "Delete"}
          </motion.button>
        </div>
      </div>

      {/* ── Plaid account counts (D5) ── admin/owner only, hidden in manual-only mode ── */}
      {isAdminish && plaidCounts && currentUser?.plaid_enabled !== false && (
        <div className={`${theme.surface} rounded-2xl border ${theme.border} p-4`}>
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-sm">Plaid account counts</h3>
            <span className={`text-[10px] ${theme.textSubtle}`}>
              {plaidCounts.itemCount} item{plaidCounts.itemCount === 1 ? "" : "s"} · {plaidCounts.totalAccounts} accounts
            </span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
            <div className={`p-3 rounded-xl border ${theme.border}`}>
              <div className={`text-[10px] font-semibold uppercase ${theme.textSubtle}`}>Investment</div>
              <div className="text-xl font-bold text-violet-500">{plaidCounts.counts.investment}</div>
              <div className={`text-[10px] ${theme.textSubtle}`}>higher per-item cost</div>
            </div>
            <div className={`p-3 rounded-xl border ${theme.border}`}>
              <div className={`text-[10px] font-semibold uppercase ${theme.textSubtle}`}>Cash / Depository</div>
              <div className="text-xl font-bold text-emerald-500">{plaidCounts.counts.cash}</div>
            </div>
            <div className={`p-3 rounded-xl border ${theme.border}`}>
              <div className={`text-[10px] font-semibold uppercase ${theme.textSubtle}`}>Credit</div>
              <div className="text-xl font-bold text-rose-500">{plaidCounts.counts.credit}</div>
            </div>
            <div className={`p-3 rounded-xl border ${theme.border}`}>
              <div className={`text-[10px] font-semibold uppercase ${theme.textSubtle}`}>Loan / Other</div>
              <div className={`text-xl font-bold ${theme.textMuted}`}>{plaidCounts.counts.loan + plaidCounts.counts.other}</div>
            </div>
          </div>
          <p className={`text-[10px] ${theme.textSubtle} mt-2`}>
            Plaid-linked accounts only; manual accounts aren't counted. Use to size flat member fees against Plaid product cost.
          </p>
        </div>
      )}

      {/* ── Broadcast composer + history (D4) ── admin/owner only ── */}
      {isAdminish && (
        <div className={`${theme.surface} rounded-2xl border ${theme.border} p-4`}>
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-semibold text-sm">Broadcast banner (desktop)</h3>
            <span className={`text-[10px] ${theme.textSubtle}`}>Shown to every user until dismissed</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-[1fr_140px_180px_auto] gap-2 items-start">
            <textarea
              value={bcDraft.message}
              onChange={e => setBcDraft({ ...bcDraft, message: e.target.value.slice(0, 500) })}
              placeholder="e.g. Maintenance window tonight 10pm–11pm ET"
              rows={2}
              className={`px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`} />
            <select value={bcDraft.severity}
              onChange={e => setBcDraft({ ...bcDraft, severity: e.target.value })}
              className={`px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`}>
              <option value="info">Info (sky)</option>
              <option value="warning">Warning (amber)</option>
              <option value="critical">Critical (rose)</option>
            </select>
            <input type="datetime-local" value={bcDraft.expires_at}
              onChange={e => setBcDraft({ ...bcDraft, expires_at: e.target.value })}
              placeholder="Optional expires-at"
              className={`px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`} />
            <button type="button" onClick={submitBroadcast} disabled={bcSaving}
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-violet-500 text-white disabled:opacity-60">
              {bcSaving ? "Publishing…" : "Publish"}
            </button>
          </div>
          {broadcasts.length > 0 && (
            <div className={`mt-3 max-h-48 overflow-y-auto rounded-lg border ${theme.border} divide-y ${theme.divide}`}>
              {broadcasts.map(b => {
                const active = !b.archivedAt && (!b.expiresAt || new Date(b.expiresAt) > new Date());
                const sevColor = b.severity === "critical" ? "text-rose-500"
                             : b.severity === "warning"  ? "text-amber-500"
                             :                              "text-sky-500";
                return (
                  <div key={b.id} className="flex items-start gap-2 px-3 py-2 text-xs">
                    <div className={`font-bold uppercase text-[10px] ${sevColor} min-w-[60px]`}>{b.severity}</div>
                    <div className="flex-1 min-w-0">
                      <div className={active ? "" : `line-through ${theme.textSubtle}`}>{b.message}</div>
                      <div className={`text-[10px] ${theme.textSubtle}`}>
                        {new Date(b.createdAt).toLocaleString()} · {b.createdByEmail || "system"}
                        {b.expiresAt ? ` · expires ${new Date(b.expiresAt).toLocaleString()}` : ""}
                        {b.archivedAt ? " · archived" : ""}
                      </div>
                    </div>
                    {active && (
                      <button type="button" onClick={() => archiveBroadcast(b.id)}
                        className="text-[10px] font-semibold text-rose-500 hover:underline">
                        Archive
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── Audit log (last 100, tiered retention) ── */}
      <div className={`${theme.surface} rounded-2xl border ${theme.border} p-4`}>
        <div className="flex items-center justify-between mb-2">
          <h3 className="font-semibold text-sm">Audit log</h3>
          <span className={`text-[10px] ${theme.textSubtle}`}>Routine: 48 h · Major: 7 d</span>
        </div>
        <div className={`max-h-56 overflow-y-auto rounded-lg border ${theme.border} ${darkMode ? "bg-slate-900/40" : "bg-slate-50"}`}>
          {audit.length === 0 && (
            <div className={`text-xs ${theme.textSubtle} px-3 py-4 text-center`}>No entries.</div>
          )}
          {audit.map(a => (
            <div key={a.id}
              className={`text-[11px] px-3 py-1.5 border-b ${theme.border} last:border-0 flex items-center justify-between gap-2 ${
                a.isMajor
                  ? `border-l-4 ${darkMode ? "border-l-rose-500 bg-rose-500/10" : "border-l-rose-500 bg-rose-50"}`
                  : ""
              }`}>
              <div className="min-w-0 flex-1 flex items-center gap-1.5">
                {a.isMajor && (
                  <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${darkMode ? "bg-rose-500/25 text-rose-300" : "bg-rose-200 text-rose-800"}`}>
                    Major
                  </span>
                )}
                <span className="font-mono">{a.action}</span>
                {a.userEmail && <span className={`${theme.textSubtle} ml-1`}>{a.userEmail}</span>}
              </div>
              <div className={`${theme.textSubtle} truncate text-right`} style={{ maxWidth: "55%" }}>
                {a.ip || "?"}{a.location ? ` · ${a.location}` : ""}
                <span className="ml-2">{new Date(a.createdAt).toLocaleString()}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <ConfirmDialog
        open={!!toRemove}
        onCancel={() => !removing && setToRemove(null)}
        onConfirm={performRemove}
        theme={theme} darkMode={darkMode}
        busy={removing}
        title="Remove this user?"
        message={toRemove && `${toRemove.name || toRemove.email} will be deleted along with all their accounts, transactions, budgets, goals, and notes. This cannot be undone.`}
        confirmLabel="Remove user"
      />

      {/* Role-change confirmation — fired by the save bar when any role
          dropdown has been staged. Cancelling leaves the staged changes
          intact so the user can keep editing or undo manually. */}
      <ConfirmDialog
        open={confirmRoleChanges}
        onCancel={() => !saving && setConfirmRoleChanges(false)}
        onConfirm={commitSave}
        theme={theme} darkMode={darkMode}
        busy={saving}
        title="Confirm role change"
        message={roleChangeMessage}
        confirmLabel="Yes, apply"
      />

      {/* Notification cleanup confirmation — destructive bulk delete. */}
      <ConfirmDialog
        open={confirmCleanup}
        onCancel={() => !cleanupBusy && setConfirmCleanup(false)}
        onConfirm={runCleanup}
        theme={theme} darkMode={darkMode}
        busy={cleanupBusy}
        title="Delete old notifications?"
        message={`Every in-app notification older than ${cleanupDays} day${cleanupDays == 1 ? "" : "s"} will be permanently removed across all users. This cannot be undone.`}
        confirmLabel="Delete notifications"
      />
    </div>
  );
}

// ─── Mobile Banks & Accounts section (shown inside Settings on mobile) ───────
function MobileBanksSection({ theme, darkMode, toast }) {
  // refreshAll kept for Plaid sync / disconnect / link-success / delete-
  // account handlers (cascading effects). The one clean site — adding
  // a manual account — uses the narrower refreshers. Mirrors
  // AccountsTab's call-site pattern 1:1.
  const {
    accounts, refreshAll,
    refreshAccounts, refreshSummary, refreshAssets,
  } = useData();
  const { user: _mbsUser } = useAuth();
  const plaidEnabled = !(_mbsUser && _mbsUser.plaid_enabled === false);
  const [items, setItems] = useState([]);
  const [removingId, setRemovingId] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [adding, setAdding] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [form, setForm] = useState({ name: "", type: "cash", subtype: "", balance: "", institution: "", link_asset_id: "" });
  const [linkableAssets, setLinkableAssets] = useState([]);

  const loadItems = useCallback(async () => {
    try { setItems(await api.listPlaidItems()); } catch {}
  }, []);
  useEffect(() => { loadItems(); }, [loadItems]);
  useEffect(() => {
    if (!showAdd) return;
    api.listAssets()
      .then(list => setLinkableAssets(list.filter(a => !a.loanAccountId)))
      .catch(() => setLinkableAssets([]));
  }, [showAdd]);

  const sync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      await api.syncPlaid();
      toast?.("Sync queued", "success");
      setTimeout(() => { refreshAll(); loadItems(); }, 2000);
    } catch (e) { toast?.("Sync failed: " + (e.message || ""), "error"); }
    finally { setTimeout(() => setSyncing(false), 1500); }
  };

  const removeItem = async (item) => {
    if (!window.confirm(`Disconnect ${item.institutionName || "this bank"}? Accounts and transactions from it will be removed.`)) return;
    setRemovingId(item.id);
    try {
      await api.deletePlaidItem(item.id);
      toast?.("Bank disconnected", "success");
      await loadItems(); await refreshAll();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setRemovingId(null); }
  };

  const removeAccount = async (acc) => {
    if (acc.plaidItemId) { toast?.("Disconnect via Connected Banks", "warning"); return; }
    if (!window.confirm(`Delete ${acc.name}?`)) return;
    try { await api.deleteAccount(acc.id); refreshAll(); toast?.("Deleted", "success"); }
    catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  const submitAdd = async (e) => {
    e.preventDefault();
    setAdding(true);
    try {
      await api.createAccount({
        name: form.name.trim(),
        type: form.type,
        subtype: form.subtype.trim() || undefined,
        balance: Number(form.balance) || 0,
        institution: form.institution.trim() || undefined,
        link_asset_id: form.type === "loan" && form.link_asset_id
          ? Number(form.link_asset_id) : undefined,
      });
      toast?.("Account added", "success");
      setShowAdd(false);
      setForm({ name: "", type: "cash", subtype: "", balance: "", institution: "", link_asset_id: "" });
      // Narrow refresh — same reasoning as AccountsTab's submitAdd: new
      // account has no transactions yet, so only accounts + summary +
      // (loan-type → asset backref) need to re-fetch.
      refreshAccounts(); refreshSummary(); refreshAssets();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setAdding(false); }
  };

  const manualAccounts = accounts.filter(a => !a.plaidItemId);
  const inputCls = `w-full px-3 py-2.5 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  return (
    <div className={`${theme.surface} border ${theme.border} rounded-2xl p-5 space-y-4`}>
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">{plaidEnabled ? "Banks & Accounts" : "Accounts"}</h3>
        {plaidEnabled && (
          <motion.button whileTap={{ scale: 0.95 }} onClick={sync} disabled={syncing || items.length === 0}
            className={`flex items-center gap-1.5 px-3 py-1.5 ${theme.surface} border ${theme.border} rounded-lg text-xs font-medium disabled:opacity-50`}>
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            {syncing ? "Syncing…" : "Sync"}
          </motion.button>
        )}
      </div>

      <PlaidLinkButton onSuccess={() => { refreshAll(); loadItems(); }} full />

      {items.length > 0 && (
        <div>
          <div className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-2`}>Connected Banks</div>
          <div className={`rounded-xl border ${theme.border} divide-y ${theme.divide}`}>
            {items.map(item => (
              <div key={item.id} className="flex items-center justify-between px-3 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-violet-100 dark:bg-violet-500/20 flex items-center justify-center flex-shrink-0">
                    <Building2 className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-medium text-sm truncate private-name" tabIndex={0}>{item.institutionName || "Bank"}</div>
                    <div className={`text-[11px] ${theme.textSubtle} truncate`}>
                      {item.lastSyncAt ? `Synced ${new Date(item.lastSyncAt).toLocaleDateString()}` : "Not yet synced"}
                    </div>
                  </div>
                </div>
                <button onClick={() => removeItem(item)} disabled={removingId === item.id}
                  className={`text-xs font-medium px-2.5 py-1 rounded-lg disabled:opacity-50 ${darkMode ? "text-rose-400 hover:bg-rose-500/10" : "text-rose-600 hover:bg-rose-50"}`}>
                  {removingId === item.id ? "…" : "Remove"}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div>
        <div className="flex items-center justify-between mb-2">
          <div className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider`}>Manual Accounts</div>
          <button onClick={() => setShowAdd(true)}
            className="text-xs font-semibold text-violet-500 flex items-center gap-1">
            <Plus className="w-3.5 h-3.5" /> Add
          </button>
        </div>
        {manualAccounts.length === 0 ? (
          <p className={`text-xs ${theme.textSubtle} text-center py-3`}>
            No manual accounts. Use "Add" for banks Plaid doesn't support.
          </p>
        ) : (
          <div className={`rounded-xl border ${theme.border} divide-y ${theme.divide}`}>
            {manualAccounts.map(a => (
              <div key={a.id} className="flex items-center justify-between px-3 py-2.5">
                <div className="min-w-0">
                  <div className="font-medium text-sm truncate private-name" tabIndex={0}>{a.name}</div>
                  <div className={`text-[11px] ${theme.textSubtle} truncate`}><span className="private-name" tabIndex={0}>{a.institution || a.type}</span> · <span className="private-amount" tabIndex={0}>{fmt(a.balance)}</span></div>
                </div>
                <button onClick={() => removeAccount(a)}
                  className={`text-xs font-medium px-2.5 py-1 rounded-lg ${darkMode ? "text-rose-400 hover:bg-rose-500/10" : "text-rose-600 hover:bg-rose-50"}`}>
                  Delete
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <Sheet open={showAdd} onClose={() => setShowAdd(false)} title="Add Manual Account" theme={theme}>
        <form onSubmit={submitAdd} className="space-y-3">
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Account Name</label>
            <input required value={form.name} onChange={e => setForm({ ...form, name: e.target.value })}
              placeholder="My Checking" className={inputCls} />
          </div>
          <div>
            <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Institution</label>
            <input value={form.institution} onChange={e => setForm({ ...form, institution: e.target.value })}
              placeholder="Bank or institution name" className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Type</label>
              <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })} className={inputCls}>
                <option value="cash">Cash / Checking</option>
                <option value="credit">Credit Card</option>
                <option value="investment">Investment</option>
                <option value="loan">Loan</option>
              </select>
            </div>
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>Balance</label>
              <input type="number" step="0.01" required value={form.balance}
                onChange={e => setForm({ ...form, balance: e.target.value })}
                placeholder="0.00" className={inputCls} />
            </div>
          </div>
          {form.type === "loan" && (
            <div>
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1.5 block`}>
                Backing asset (optional)
              </label>
              {linkableAssets.length === 0 ? (
                <div className={`text-xs ${theme.textSubtle} px-3 py-2 border ${theme.border} rounded-xl`}>
                  No unlinked assets yet. Add one under Assets & valuables to pair this loan with a car, boat, or property.
                </div>
              ) : (
                <select value={form.link_asset_id}
                  onChange={e => setForm({ ...form, link_asset_id: e.target.value })} className={inputCls}>
                  <option value="">Don't link</option>
                  {linkableAssets.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.name} · value {fmt(Number(a.currentValue) || 0)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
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
    </div>
  );
}

// ─── Reusable sticky "unsaved changes" save bar + side ribbon ───────────────
// Used by Settings and the Admin panel. Pinned at the top of the parent's
// scroll context when dirty; a small floating ribbon slides in on the right
// once the user has scrolled past the bar and click-scrolls them back to it.
function SaveBar({ dirty, saving, onSave, theme, darkMode, label = "You have unsaved changes" }) {
  const [scrolledFromTop, setScrolledFromTop] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolledFromTop(window.scrollY > 120);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  const scrollToTop = () => window.scrollTo({ top: 0, behavior: "smooth" });
  return (
    <>
      <AnimatePresence initial={false}>
        {dirty && (
          <motion.div
            key="save-bar"
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.18 }}
            className="sticky top-0 z-30 -mx-1 px-1">
            <div className={`flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border shadow-lg ${
              darkMode
                ? "bg-violet-500/15 border-violet-500/40 text-violet-50 backdrop-blur"
                : "bg-violet-50 border-violet-200 text-violet-900 backdrop-blur"
            }`}>
              <div className="text-sm font-medium">{label}</div>
              <motion.button whileTap={{ scale: 0.95 }} type="button"
                onClick={onSave} disabled={saving}
                className="bg-violet-500 hover:bg-violet-600 text-white px-4 py-2 rounded-xl text-sm font-semibold disabled:opacity-60">
                {saving ? "Saving…" : "Save changes"}
              </motion.button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {dirty && scrolledFromTop && (
          <motion.button key="save-ribbon" type="button"
            onClick={scrollToTop}
            initial={{ opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 40 }}
            whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.96 }}
            transition={{ duration: 0.18 }}
            className="fixed right-0 top-24 z-40 pl-3 pr-4 py-2 rounded-l-xl bg-violet-500 text-white text-xs font-semibold shadow-lg shadow-violet-500/30 flex items-center gap-2"
            aria-label="Scroll to save bar">
            <ArrowUpRight className="w-3.5 h-3.5 -rotate-90" />
            Save Changes?
          </motion.button>
        )}
      </AnimatePresence>
    </>
  );
}

// ── Push devices (D11) ────────────────────────────────────────────────
// Lists every browser/PWA the user has enrolled for push, with a revoke
// button per row. Endpoint URLs are opaque and not shown — user_agent
// is the human-readable identifier. Revoke DELETEs the server row so
// the daily/inline push fanout skips that device; the browser's own
// PushSubscription is left alone (silently stops receiving). Users on
// their current device see a "this browser" hint against the row that
// matches — best-effort match by looking at navigator.userAgent.
function PushDevicesPanel({ theme, darkMode, toast, showAdvanced = false }) {
  const [rows, setRows] = useState(null); // null = loading
  const [busyId, setBusyId] = useState(null);
  const currentUA = (typeof navigator !== "undefined" && navigator.userAgent) || "";
  const load = async () => {
    try { setRows(await api.listPushSubscriptions()); }
    catch { setRows([]); }
  };
  useEffect(() => { load(); }, []);

  const revoke = async (id) => {
    setBusyId(id);
    try {
      // No public endpoint by id — but each row has a unique server-side
      // id; we surface a delete-by-endpoint API. Backend also accepts a
      // body-less DELETE that wipes everything. For per-row we need the
      // endpoint, which isn't returned to the client. So we send a
      // targeted delete via a new admin-style endpoint... For now,
      // revoke ONE row by calling the wipe-all endpoint filtered by
      // the row's id via the manage-devices sub-route.
      await api.deletePushSubscriptionById(id);
      toast?.("Device revoked", "success");
      await load();
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
    finally { setBusyId(null); }
  };

  if (rows === null) {
    return <div className={`text-xs ${theme.textSubtle}`}>Loading devices…</div>;
  }
  if (rows.length === 0) {
    return (
      <div className={`text-xs ${theme.textSubtle} border ${theme.border} rounded-xl px-3 py-2`}>
        No push devices enrolled yet. Toggle push on above to enroll this browser.
      </div>
    );
  }
  const uaLabel = (ua) => {
    if (!ua) return "Unknown device";
    // Cheap browser/OS identification. Full UA is shown in the tooltip.
    let browser = "Browser";
    if (/Edg\//.test(ua)) browser = "Edge";
    else if (/Chrome\//.test(ua)) browser = "Chrome";
    else if (/Firefox\//.test(ua)) browser = "Firefox";
    else if (/Safari\//.test(ua)) browser = "Safari";
    let os = "";
    if (/iPhone|iPad|iPod/.test(ua)) os = " on iPhone/iPad";
    else if (/Android/.test(ua)) os = " on Android";
    else if (/Windows/.test(ua)) os = " on Windows";
    else if (/Macintosh|Mac OS/.test(ua)) os = " on macOS";
    else if (/Linux/.test(ua)) os = " on Linux";
    return `${browser}${os}`;
  };

  return (
    <div className={`border ${theme.border} rounded-xl divide-y ${theme.divide}`}>
      <div className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-wider ${theme.textSubtle} ${darkMode ? "bg-slate-800" : "bg-slate-50"}`}>
        Enrolled devices ({rows.length})
      </div>
      {rows.map(d => {
        const isCurrent = d.userAgent && currentUA && d.userAgent.slice(0, 100) === currentUA.slice(0, 100);
        return (
          <div key={d.id} className="flex items-center gap-3 px-3 py-2 text-xs">
            <div className="flex-1 min-w-0">
              <div className="font-medium truncate" title={d.userAgent || ""}>
                {uaLabel(d.userAgent)}
                {isCurrent ? <span className={`ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${darkMode ? "bg-violet-500/15 text-violet-300" : "bg-violet-50 text-violet-700"}`}>this browser</span> : null}
              </div>
              <div className={theme.textSubtle}>
                Added {new Date(d.createdAt).toLocaleDateString()}
                {d.lastUsedAt ? ` · last used ${new Date(d.lastUsedAt).toLocaleDateString()}` : " · never used"}
              </div>
            </div>
            {showAdvanced && (
              <button type="button" disabled={busyId === d.id}
                onClick={async () => {
                  setBusyId(d.id);
                  try {
                    const r = await api.sendTestPush(d.id);
                    toast?.(`Test push sent (${r.sent} delivered)`, "success");
                  } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
                  finally { setBusyId(null); }
                }}
                className={`px-2 py-1 rounded-lg text-[11px] font-semibold text-violet-500 hover:bg-violet-500/10 disabled:opacity-40`}>
                {busyId === d.id ? "…" : "Test"}
              </button>
            )}
            <button type="button" disabled={busyId === d.id}
              onClick={() => revoke(d.id)}
              className="px-2 py-1 rounded-lg text-[11px] font-semibold text-rose-500 hover:bg-rose-500/10 disabled:opacity-40">
              {busyId === d.id ? "…" : "Revoke"}
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ── Biometric lock settings panel (D12) — mobile only ──────────────────
// Owns the FaceID / TouchID enrollment + toggle + manage-devices UI.
// Shown only when the browser supports WebAuthn; falls back to an
// explanatory disabled tile when unsupported (older iOS, Firefox
// Focus, etc). Enrolling a device implicitly enables the lock; the
// toggle then lets the user turn it off without wiping the credential.
function BiometricLockPanel({ theme, darkMode, toast, user, onUpdate }) {
  const [creds, setCreds] = useState([]);
  const [busy, setBusy] = useState(false);
  const [lockEnabled, setLockEnabled] = useState(!!user?.biometric_lock_enabled);
  const load = useCallback(async () => {
    try { setCreds(await api.webauthnListCredentials()); }
    catch { /* stay empty */ }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setLockEnabled(!!user?.biometric_lock_enabled); }, [user?.biometric_lock_enabled]);

  const supported = webauthnSupported();

  const enroll = async () => {
    if (busy) return;
    setBusy(true);
    const r = await enrollBiometric();
    setBusy(false);
    if (r.ok) {
      toast?.("Device enrolled — biometric lock is on", "success");
      setLockEnabled(true);
      await load();
      onUpdate?.();
    } else if (r.reason === "denied") {
      toast?.("Cancelled", "warning");
    } else if (r.reason === "unsupported") {
      toast?.("Your browser doesn't support FaceID / TouchID here", "error");
    } else {
      toast?.("Enroll failed. Try again from the home-screen PWA.", "error");
    }
  };

  const flipLock = async (v) => {
    // Turning the lock OFF requires a fresh biometric verification —
    // stops someone with an unlocked-app session from just flipping the
    // toggle off. Turning it ON doesn't require re-auth since the user
    // is inherently past the lock at that point.
    if (!v && lockEnabled) {
      const r = await unlockBiometric();
      if (!r.ok) {
        // Roll the visible toggle back — this fires when the biometric
        // was cancelled OR failed. Silent for "denied" (cancelled),
        // toast for real errors.
        if (r.reason !== "denied") {
          toast?.("Couldn't verify. Try again.", "error");
        }
        return;
      }
    }
    setLockEnabled(v);
    try {
      await api.webauthnSetLockEnabled(v);
      toast?.(v ? "Lock enabled" : "Lock disabled", "success");
      onUpdate?.();
    } catch (e) {
      setLockEnabled(!v);
      toast?.("Failed: " + (e.message || ""), "error");
    }
  };

  const revoke = async (id) => {
    if (!window.confirm("Remove this device? You'll need to enroll again next time.")) return;
    // Removing a device weakens the lock, so gate it behind biometric
    // the same way disabling does. Same UX for both destructive actions.
    const auth = await unlockBiometric();
    if (!auth.ok) {
      if (auth.reason !== "denied") {
        toast?.("Couldn't verify. Try again.", "error");
      }
      return;
    }
    try {
      const r = await api.webauthnDeleteCredential(id);
      toast?.("Device removed", "success");
      await load();
      if (!r.remaining) {
        setLockEnabled(false);
        onUpdate?.();
      }
    } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
  };

  return (
    <div className={`${theme.surface} border ${theme.border} rounded-2xl p-4 space-y-3`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold flex items-center gap-1.5">
            <Lock className="w-4 h-4 text-violet-500" /> Require {biometricMethodName()} to open
          </div>
          <div className={`text-xs ${theme.textSubtle} mt-0.5`}>
            Locks the app after 5 minutes idle or when reopened. Your login stays valid — this only gates who can see your data on this device. Works with any unlock method your phone already uses (biometric or passcode).
            {!supported && <> <span className="text-amber-500">Not supported by this browser.</span></>}
          </div>
        </div>
        {creds.length > 0 && (
          <Toggle checked={lockEnabled} darkMode={darkMode} onChange={flipLock} />
        )}
      </div>

      {supported && creds.length === 0 && (
        <button type="button" onClick={enroll} disabled={busy}
          className="w-full py-2.5 rounded-xl bg-violet-500 text-white text-sm font-semibold disabled:opacity-60">
          {busy ? "Enrolling…" : `Enable ${biometricMethodName()}`}
        </button>
      )}

      {supported && creds.length > 0 && (
        <div>
          <div className={`text-[10px] font-semibold uppercase tracking-wider ${theme.textSubtle} mb-1`}>
            Enrolled devices ({creds.length})
          </div>
          <div className={`border ${theme.border} rounded-xl divide-y ${theme.divide}`}>
            {creds.map(c => (
              <div key={c.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate">{c.deviceName || "Unknown device"}</div>
                  <div className={theme.textSubtle}>
                    Added {new Date(c.createdAt).toLocaleDateString()}
                    {c.lastUsedAt ? ` · last used ${new Date(c.lastUsedAt).toLocaleDateString()}` : " · never used"}
                  </div>
                </div>
                <button type="button" onClick={() => revoke(c.id)}
                  className="px-2 py-1 rounded-lg text-[11px] font-semibold text-rose-500 hover:bg-rose-500/10">
                  Remove
                </button>
              </div>
            ))}
          </div>
          <button type="button" onClick={enroll} disabled={busy}
            className={`w-full mt-2 py-2 rounded-lg text-xs font-semibold text-violet-500 border border-dashed ${theme.border} hover:bg-violet-500/5 disabled:opacity-60`}>
            {busy ? "Enrolling…" : "+ Add another device"}
          </button>
        </div>
      )}
    </div>
  );
}

function SettingsPanel({ user, onUpdate, theme, darkMode, onToggleDark }) {
  const toast = useToast();
  const isDesktop = useIsDesktop();
  const fileInputRef = useRef(null);
  const rootRef = useRef(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  // "Clear all my data" — the confirmation form pops open inline so the
  // user has to type their email before the button is armed.
  const [clearDataOpen, setClearDataOpen] = useState(false);
  const [clearDataTyped, setClearDataTyped] = useState("");
  const [clearingAllData, setClearingAllData] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);
  const [importingQuicken, setImportingQuicken] = useState(false);
  const [quickenAccountId, setQuickenAccountId] = useState("");
  const [importPreview, setImportPreview] = useState(null);
  const quickenInputRef = useRef(null);
  const [saving, setSaving] = useState(false);
  // refreshAll kept here for "Clear all my data" (nuclear). AssetsPanel
  // mutations get a narrower pair — assets table + net worth only.
  const {
    accounts, refreshAll,
    refreshAssets, refreshSummary,
  } = useData();

  // Snapshot of "what the server currently has" so we can detect unsaved
  // changes by comparing to `form`. Built lazily once at mount; reset
  // every successful save so the dirty flag clears.
  const buildSnapshot = (u) => ({
    name: u.name || "",
    notification_email: u.notification_email !== false,
    notification_push: u.notification_push !== false,
    notify_large_txn:       u.notify_large_txn       !== false,
    large_txn_threshold:    Number(u.large_txn_threshold ?? 500),
    notify_income:          u.notify_income          !== false,
    income_threshold:       Number(u.income_threshold ?? 100),
    notify_budget_warning:  u.notify_budget_warning  !== false,
    budget_warning_pct:     Number(u.budget_warning_pct ?? 80),
    notify_budget_exceeded: u.notify_budget_exceeded !== false,
    notify_goal_milestone:  u.notify_goal_milestone  !== false,
    notify_bill_reminders:  u.notify_bill_reminders  !== false,
    notify_bill_days_before: Number(u.notify_bill_days_before ?? 3),
    notify_cashflow_enabled: !!u.notify_cashflow_enabled,
    notify_cashflow_min:     Number(u.notify_cashflow_min ?? 0),
    notify_budget_usage_enabled: !!u.notify_budget_usage_enabled,
    notify_budget_usage_pct: Number(u.notify_budget_usage_pct ?? 90),
    notify_marked_present_stale:      u.notify_marked_present_stale !== false,
    notify_marked_present_stale_days: Number(u.notify_marked_present_stale_days ?? 60),
    // push_frequency is always "instant" now — kept in the payload for
    // back-compat but the cadence selector was removed since batching a
    // lock-screen alert defeats its purpose.
    push_frequency:          "instant",
    privacy_mode:           !!u.privacy_mode,
    week_start:             Number(u.week_start ?? 0),
    email_frequency:        u.email_frequency || "daily",
    email_weekday:          Number(u.email_weekday ?? 1),
  });
  const [form, setForm] = useState(() => buildSnapshot(user));
  const [original, setOriginal] = useState(() => buildSnapshot(user));
  // Cheap deep-equal via stringify — both sides are flat objects of the
  // same shape so key order is deterministic.
  const dirty = useMemo(
    () => JSON.stringify(form) !== JSON.stringify(original),
    [form, original]
  );

  // Integer input helper that strips non-digits and clamps. Used by the
  // threshold inputs and the budget-warning %.
  const intChange = (key, max = 1_000_000) => (e) => {
    const raw = e.target.value.replace(/[^\d]/g, "");
    const n = raw === "" ? "" : Math.min(max, Math.max(1, Number(raw)));
    setForm(f => ({ ...f, [key]: n }));
  };

  const save = async (e) => {
    e?.preventDefault?.();
    if (!dirty || saving) return;
    setSaving(true);
    try {
      // Coerce empty strings → server default by sending the current row's
      // value; the server's COALESCE leaves it alone if null.
      const payload = { ...form };
      for (const k of ["large_txn_threshold", "income_threshold", "budget_warning_pct",
                       "notify_bill_days_before", "notify_cashflow_min",
                       "notify_budget_usage_pct"]) {
        if (payload[k] === "" || payload[k] === null) delete payload[k];
        else if (payload[k] !== undefined) payload[k] = Number(payload[k]) || 0;
      }
      await api.updateMe(payload);
      // Clear dirty by re-baselining original to the current form.
      setOriginal(form);
      toast?.("Settings saved", "success");
      onUpdate?.();
    } catch (err) { toast?.("Failed: " + err.message, "error"); }
    finally { setSaving(false); }
  };


  // Toggle lives at module scope below (SettingsToggle). Previously
  // defined inline here, but the module-scope NotifRow needs it too, so
  // it had to move out.

  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;
  const numCls   = `w-28 px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500 text-right`;
  // Notifications all live under the email switch — when email is off OR the
  // server-side EMAIL_CONFIG is disabled, everything below is greyed out.
  const emailOn = form.notification_email && user.email_enabled;

  // NotifRow lives at module scope below — inlined here it would
  // re-create the component on every render and lose focus on every
  // keystroke in its children's threshold inputs (same bug pattern as
  // the paystub Section).

  // CSV import: pick a file, read text, POST it.
  const handleCsvFile = async (file) => {
    if (!file) return;
    setImportingCsv(true);
    try {
      const text = await file.text();
      const r = await api.importTransactionsCSV(text);
      toast?.(`Imported ${r.imported} (skipped ${r.skipped})`, "success");
      onUpdate?.();
    } catch (e) {
      toast?.("Import failed: " + (e.message || ""), "error");
    } finally { setImportingCsv(false); }
  };

  // QIF / OFX / QFX import. Same pattern as CSV, but with an account
  // dropdown that binds every imported row to a chosen account (or
  // leaves them account-less for later assignment). Bank exports don't
  // carry account context so this is the only way to tie them in.
  //
  // Two paths:
  //   - User picked an existing account from the dropdown → bind every
  //     row to that account (legacy fast path).
  //   - User left "auto-detect" → run preview_only=1, open the mapping
  //     sheet with per-file-account choices, then send the mapping.
  const handleQuickenFile = async (file) => {
    if (!file) return;
    setImportingQuicken(true);
    try {
      const acctId = quickenAccountId ? Number(quickenAccountId) : null;
      const isMny = /\.mny$/i.test(file.name);
      let mnyPassword = null;
      if (isMny) {
        const pw = window.prompt(
          "Microsoft Money file — enter the file password if you remember it, or leave blank and sunriise will attempt to unlock it. Cancel to abort.",
          ""
        );
        if (pw === null) { setImportingQuicken(false); return; }
        mnyPassword = pw;
      }
      // Prepare the raw payload once; every subsequent call re-uses it.
      let contentText = null, contentB64 = null;
      if (isMny) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        contentB64 = btoa(bin);
      } else {
        contentText = await file.text();
      }
      const call = (opts) => isMny
        ? api.importMny(contentB64, { ...opts, password: mnyPassword })
        : api.importQuicken(contentText, opts);
      // Path 1: account already chosen — do the direct import.
      if (acctId) {
        await runImportWithDedupe(() => call({ accountId: acctId, allowDuplicates: false }),
                                  () => call({ accountId: acctId, allowDuplicates: true }));
        return;
      }
      // Path 2: preview → mapping sheet. If the file only names a
      // single unnamed bucket, we could still ask the user which
      // existing account to bind it to.
      const preview = await call({ previewOnly: true });
      if (!preview.preview || !Array.isArray(preview.accounts) || preview.accounts.length === 0) {
        // Preview came back empty — nothing to import.
        toast?.("Nothing to import (0 transactions found)", "warning");
        return;
      }
      setImportPreview({
        format: preview.format,
        accounts: preview.accounts,
        totalTxns: preview.totalTxns,
        // The mapping sheet fills this in with per-account choices, then
        // calls submitImportMapping which uses these callbacks.
        onSubmit: async (mapping) => {
          await runImportWithDedupe(
            () => call({ accountMapping: mapping, allowDuplicates: false }),
            () => call({ accountMapping: mapping, allowDuplicates: true }),
          );
        },
      });
    } catch (e) {
      toast?.("Import failed: " + (e.message || ""), "error");
    } finally { setImportingQuicken(false); }
  };

  // Shared post-import UX: toast the result, prompt on duplicates.
  const runImportWithDedupe = async (callWithoutDupes, callWithDupes) => {
    const r = await callWithoutDupes();
    let extra = "";
    if (r.duplicates > 0) {
      const importAnyway = window.confirm(
        `${r.duplicates} row${r.duplicates === 1 ? " looks" : "s look"} like duplicate${r.duplicates === 1 ? "" : "s"} of existing transactions (same amount within ±3 days). Import them anyway?\n\nOK = import all\nCancel = keep skipped`
      );
      if (importAnyway) {
        const r2 = await callWithDupes();
        extra = ` · +${r2.imported - r.imported} dupes imported`;
      } else {
        extra = ` · ${r.duplicates} dupes skipped`;
      }
    }
    const acctExtra = (r.createdAccountIds && r.createdAccountIds.length)
      ? ` · ${r.createdAccountIds.length} account${r.createdAccountIds.length === 1 ? "" : "s"} created`
      : "";
    toast?.(`Imported ${r.imported} ${(r.format || "").toUpperCase()} txns${extra}${acctExtra}`, "success");
    onUpdate?.();
  };

  return (
    <div className="space-y-4" ref={rootRef}>
      <SaveBar dirty={dirty} saving={saving} onSave={save} theme={theme} darkMode={darkMode} />

      {/* ── Appearance + display prefs ── */}
      <div className={`${theme.surface} border ${theme.border} rounded-2xl p-5 space-y-4`}>
        <h3 className="font-semibold">Appearance</h3>
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-medium">Dark mode</div>
            <div className={`text-xs ${theme.textSubtle} mt-0.5`}>Synced across all your devices</div>
          </div>
          <Toggle checked={darkMode} onChange={onToggleDark} darkMode={darkMode} />
        </div>
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <div className="text-sm font-medium">Privacy mode</div>
            <div className={`text-xs ${theme.textSubtle} mt-0.5`}>Blur dollar amounts; hover to reveal. Good for screenshots.</div>
          </div>
          <Toggle checked={form.privacy_mode} onChange={v => setForm({ ...form, privacy_mode: v })} darkMode={darkMode} />
        </div>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-medium">Week starts on</div>
            <div className={`text-xs ${theme.textSubtle} mt-0.5`}>Used by weekly budgets and date grouping.</div>
          </div>
          <select className={`${inputCls} max-w-[10rem]`} value={form.week_start}
            onChange={e => setForm({ ...form, week_start: Number(e.target.value) })}>
            {WEEK_DAYS.map(d => <option key={d.v} value={d.v}>{d.label}</option>)}
          </select>
        </div>
      </div>

      {/* Mobile-only: Banks & Accounts management lives here (desktop has its own Accounts tab) */}
      <div className="lg:hidden space-y-4">
        <MobileBanksSection theme={theme} darkMode={darkMode} toast={toast} />
        {/* Narrow refresh on asset mutations — only assets + net worth
            change; no cascade to transactions, budgets, etc. */}
        <AssetsPanel theme={theme} darkMode={darkMode} toast={toast}
          onChange={() => { refreshAssets(); refreshSummary(); }} />
      </div>

      {/* ── Account ── */}
      <div className={`${theme.surface} border ${theme.border} rounded-2xl p-5`}>
        <h3 className="font-semibold mb-4">Account</h3>
        <div className="flex items-center gap-3 mb-1">
          {user.picture ? (
            <img src={user.picture} alt="" className="w-12 h-12 rounded-full" />
          ) : (
            <div className="w-12 h-12 rounded-full bg-gradient-to-br from-violet-400 to-violet-600 flex items-center justify-center text-white font-semibold">
              {(user.name || user.email || "?")[0].toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <div className="font-medium text-sm truncate">{user.name}</div>
            <div className={`text-xs ${theme.textSubtle} truncate`}>{user.email}</div>
          </div>
        </div>
        <div className={`text-xs ${theme.textSubtle} mt-3`}>
          {/* Honest sign-in-method label — was hardcoded "Google" for
              every method regardless of what the user actually used.
              Falls back to a generic "email" label if the row predates
              the column (unmigrated legacy user who hasn't re-signed
              since 1.11.0). */}
          Signed in with {
            user.last_signin_method === "microsoft" ? "Microsoft"
            : user.last_signin_method === "one_time_link" ? "a one-time link"
            : user.last_signin_method === "google" ? "Google"
            : "email"
          } · {
            user.role === "owner" ? "Owner"
            : user.role === "admin" ? "Administrator"
            : "Member"
          }
        </div>
      </div>

      {/* ── Big save form (profile + all notification prefs) ── */}
      <form onSubmit={save} className={`${theme.surface} border ${theme.border} rounded-2xl p-5 space-y-4`}>
        <h3 className="font-semibold">Profile</h3>
        <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Display name" className={inputCls} />

        {!user.email_enabled && (
          <div className={`text-xs font-semibold text-rose-500 ${darkMode ? "bg-rose-500/10" : "bg-rose-50"} border ${darkMode ? "border-rose-500/20" : "border-rose-100"} rounded-lg px-3 py-2`}>
            ⚠ Email Config Not Enabled — set <code className="font-mono">EMAIL_CONFIG=enabled</code> in <code className="font-mono">.env</code> and restart the backend to use email notifications.
          </div>
        )}

        {/* Master email-on switch. Every notification setting below nests
            under this — when it's off the whole block greys out. */}
        <div className={`flex items-center justify-between gap-3 ${!user.email_enabled ? "opacity-50" : ""}`}>
          <div className="min-w-0">
            <div className="text-sm font-medium">Email notifications</div>
            <div className={`text-xs ${theme.textSubtle} mt-0.5`}>
              Master switch — turn this off to silence every email notification below.
            </div>
          </div>
          <Toggle
            checked={form.notification_email && user.email_enabled}
            onChange={v => {
              if (!user.email_enabled) {
                toast?.("Email is disabled on the server", "warning");
                return;
              }
              setForm({ ...form, notification_email: v });
            }}
            darkMode={darkMode}
          />
        </div>

        {/* Nested notification controls — greyed out when emailOn is false. */}
        <div className={`pl-4 border-l-2 ${darkMode ? "border-slate-700" : "border-slate-200"} space-y-3 ${!emailOn ? "opacity-50 pointer-events-none" : ""}`}>
          <NotifRow
            theme={theme} darkMode={darkMode} emailOn={emailOn}
            label="Large transactions"
            hint="Alert when a single expense exceeds your threshold."
            checked={form.notify_large_txn}
            onToggle={v => setForm({ ...form, notify_large_txn: v })}>
            <div className="flex items-center gap-2">
              <span className={`text-xs ${theme.textSubtle}`}>Threshold $</span>
              <input type="text" inputMode="numeric" pattern="[0-9]*"
                className={numCls} value={form.large_txn_threshold}
                onChange={intChange("large_txn_threshold")} />
            </div>
          </NotifRow>

          <NotifRow
            theme={theme} darkMode={darkMode} emailOn={emailOn}
            label="Income received"
            hint='Alert when a deposit lands above the threshold ("Congrats You Got Paid!").'
            checked={form.notify_income}
            onToggle={v => setForm({ ...form, notify_income: v })}>
            <div className="flex items-center gap-2">
              <span className={`text-xs ${theme.textSubtle}`}>Threshold $</span>
              <input type="text" inputMode="numeric" pattern="[0-9]*"
                className={numCls} value={form.income_threshold}
                onChange={intChange("income_threshold")} />
            </div>
          </NotifRow>

          <NotifRow
            theme={theme} darkMode={darkMode} emailOn={emailOn}
            label="Approaching budget limit"
            hint="Alert when a budget reaches a percentage of its cap."
            checked={form.notify_budget_warning}
            onToggle={v => setForm({ ...form, notify_budget_warning: v })}>
            <div className="flex items-center gap-2">
              <span className={`text-xs ${theme.textSubtle}`}>Warn at</span>
              <input type="text" inputMode="numeric" pattern="[0-9]*"
                className={numCls} value={form.budget_warning_pct}
                onChange={intChange("budget_warning_pct", 99)} />
              <span className={`text-xs ${theme.textSubtle}`}>%</span>
            </div>
          </NotifRow>

          <NotifRow
            theme={theme} darkMode={darkMode} emailOn={emailOn}
            label="Budget exceeded"
            hint="Alert when a budget goes over 100%."
            checked={form.notify_budget_exceeded}
            onToggle={v => setForm({ ...form, notify_budget_exceeded: v })} />

          <NotifRow
            theme={theme} darkMode={darkMode} emailOn={emailOn}
            label="Goal milestones"
            hint="Alert at 75% progress and when a goal completes."
            checked={form.notify_goal_milestone}
            onToggle={v => setForm({ ...form, notify_goal_milestone: v })} />

          <NotifRow
            theme={theme} darkMode={darkMode} emailOn={emailOn}
            label="Bill reminders"
            hint="Remind me before every open bill cycle's due date."
            checked={form.notify_bill_reminders}
            onToggle={v => setForm({ ...form, notify_bill_reminders: v })}>
            <div className="flex items-center gap-2">
              <span className={`text-xs ${theme.textSubtle}`}>Days before</span>
              <input type="text" inputMode="numeric" pattern="[0-9]*"
                className={numCls} value={form.notify_bill_days_before}
                onChange={e => setForm({ ...form, notify_bill_days_before: e.target.value.replace(/\D/g, "").slice(0, 2) || 0 })} />
            </div>
          </NotifRow>

          <NotifRow
            theme={theme} darkMode={darkMode} emailOn={emailOn}
            label="Cashflow low-balance warning"
            hint="Project scheduled income + open bill cycles for 30 days. Warn if the low point dips below your minimum."
            checked={form.notify_cashflow_enabled}
            onToggle={v => setForm({ ...form, notify_cashflow_enabled: v })}>
            <div className="flex items-center gap-2">
              <span className={`text-xs ${theme.textSubtle}`}>Minimum $</span>
              <input type="text" inputMode="numeric" pattern="[0-9]*"
                className={numCls} value={form.notify_cashflow_min}
                onChange={e => setForm({ ...form, notify_cashflow_min: e.target.value.replace(/\D/g, "").slice(0, 9) || 0 })} />
            </div>
          </NotifRow>

          {/* Overall budget usage threshold — mirrors the "Budget usage"
              bar on the Budgets tab. Fires once per master period when
              total spend crosses the given % of the basis. */}
          <NotifRow
            theme={theme} darkMode={darkMode} emailOn={emailOn}
            label="Overall budget usage alert"
            hint="Email + in-app alert when your total spending crosses this % of expected income (or current income when none is scheduled). Fires once per budget period."
            checked={form.notify_budget_usage_enabled}
            onToggle={v => setForm({ ...form, notify_budget_usage_enabled: v })}>
            <div className="flex items-center gap-2">
              <span className={`text-xs ${theme.textSubtle}`}>Threshold %</span>
              <input type="text" inputMode="numeric" pattern="[0-9]*"
                className={numCls} value={form.notify_budget_usage_pct}
                onChange={e => setForm({ ...form, notify_budget_usage_pct: e.target.value.replace(/\D/g, "").slice(0, 3) || 90 })} />
            </div>
          </NotifRow>

          {/* Stale marked-present credit reminder. Fires once per row
              after N days of sitting un-adopted by Plaid, so the user
              knows a credit they applied may never land naturally.
              User picks N from a fixed set (15/30/60/90) — backend
              validates against the same set to prevent poisoning. */}
          <NotifRow
            theme={theme} darkMode={darkMode} emailOn={emailOn}
            label="Stale marked-present credits"
            hint="One reminder per transaction when a Mark-Present credit has gone this many days without Plaid confirming the matching real transaction. Suggests deleting the row or un-marking it."
            checked={form.notify_marked_present_stale}
            onToggle={v => setForm({ ...form, notify_marked_present_stale: v })}>
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`text-xs ${theme.textSubtle}`}>Wait</span>
              <div className={`flex items-center gap-1 p-0.5 rounded-full ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
                {[15, 30, 60, 90].map(d => {
                  const active = Number(form.notify_marked_present_stale_days) === d;
                  return (
                    <button type="button" key={d}
                      onClick={() => setForm({ ...form, notify_marked_present_stale_days: d })}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                        active ? "bg-violet-500 text-white" : theme.textMuted
                      }`}>
                      {d}d
                    </button>
                  );
                })}
              </div>
            </div>
          </NotifRow>

          {/* Email frequency — not "digest" per request. */}
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium">Email frequency</div>
              <div className={`text-xs ${theme.textSubtle} mt-0.5`}>
                When to send the email roll-up.
              </div>
            </div>
            <select className={`${inputCls} max-w-[10rem]`} value={form.email_frequency}
              onChange={e => setForm({ ...form, email_frequency: e.target.value })}>
              <option value="instant">As they happen</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
            </select>
          </div>
          {form.email_frequency === "weekly" && (
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm font-medium">Weekly send day</div>
              <select className={`${inputCls} max-w-[10rem]`} value={form.email_weekday}
                onChange={e => setForm({ ...form, email_weekday: Number(e.target.value) })}>
                {WEEK_DAYS.map(d => <option key={d.v} value={d.v}>{d.label}</option>)}
              </select>
            </div>
          )}

          {/* "Send sample email" lives on the Admin panel only — it's a
              rate-limited, quota-spending operation that regular members
              don't need access to. */}
        </div>

        {/* Web Push — OS-level notifications on lock screen / notification
            tray. Toggling on triggers the browser's permission prompt +
            registers a per-device push subscription with the backend.
            The bell icon still shows every alert regardless of this
            toggle — it reads directly from the notifications table. */}
        <div className="flex items-center justify-between">
          <div className="min-w-0 pr-3">
            <div className="text-sm font-medium">Push notifications</div>
            <div className={`text-xs ${theme.textSubtle} mt-0.5`}>
              Send alerts to this device's lock screen and notification tray, the moment they happen. When several trigger at once you'll get one summary push (the most urgent one) instead of a wall of banners. In-app bell still shows every alert either way.
              {!pushSupported() && <> · <span className="text-amber-500">Not supported by this browser.</span></>}
            </div>
          </div>
          <Toggle checked={form.notification_push}
            onChange={async (v) => {
              // Optimistically flip the local form so the toggle reflects
              // the user's intent immediately; if the browser prompt is
              // denied, roll back and let the toast explain why.
              setForm(f => ({ ...f, notification_push: v }));
              if (v) {
                const r = await enablePush();
                if (!r.ok) {
                  setForm(f => ({ ...f, notification_push: false }));
                  if (r.reason === "denied") {
                    toast?.("Permission denied — enable in your browser's site settings first", "error");
                  } else if (r.reason === "ios-install-required") {
                    toast?.("On iPhone: tap Share → Add to Home Screen, then enable from there", "error");
                  } else if (r.reason === "no-key") {
                    toast?.("Push not configured on the server (VAPID keys missing)", "error");
                  } else if (r.reason === "unsupported") {
                    toast?.("This browser doesn't support Web Push", "error");
                  } else {
                    toast?.("Couldn't enable push", "error");
                  }
                }
              } else {
                await disablePush();
              }
            }} darkMode={darkMode} />
        </div>
        {/* iOS Safari one-time install hint. Shown only when the user is
            on iOS Safari AND hasn't installed the PWA yet — the two
            preconditions for push not working. Dismissible via toggle
            itself (once installed the check flips false). */}
        {isIosSafariNotInstalled() && (
          <div className={`${darkMode ? "bg-sky-500/10 border-sky-500/30 text-sky-300" : "bg-sky-50 border-sky-200 text-sky-800"} border rounded-xl px-3 py-2 text-xs`}>
            <b>iPhone/iPad:</b> Add Coinvane to your home screen (Share → Add to Home Screen) before enabling push. iOS only delivers Web Push to installed PWAs.
          </div>
        )}


        {/* Manage devices — enrolled push subscriptions per browser/PWA.
            Revoke removes the subscription server-side; the browser side
            is left alone (it'll silently stop receiving). This is the
            "sign out this device from push" surface. */}
        {form.notification_push && (
          <PushDevicesPanel theme={theme} darkMode={darkMode} toast={toast}
            showAdvanced={isDesktop && (user?.role === "admin" || user?.role === "owner")} />
        )}
        {/* Biometric app-lock — mobile only. Rendered here inside the
            notifications block since it's device-scoped like push. */}
        {!isDesktop && (
          <BiometricLockPanel theme={theme} darkMode={darkMode} toast={toast}
            user={user} onUpdate={onUpdate} />
        )}
        {/* No bottom Save button — the sticky bar at the top of the page is
            the single save action whenever the form is dirty. */}
      </form>

      {/* ── Data tools (CSV / PDF) ── */}
      <div className={`${theme.surface} border ${theme.border} rounded-2xl p-5 space-y-3`}>
        <h3 className="font-semibold">Data</h3>
        <div className="flex flex-wrap gap-2">
          <motion.button whileTap={{ scale: 0.97 }} type="button"
            onClick={async () => {
              try { await api.exportTransactionsCSV(); toast?.("CSV downloaded", "success"); }
              catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
            }}
            className={`text-sm font-medium ${theme.surface} border ${theme.border} px-3 py-2 rounded-xl`}>
            Export transactions (CSV)
          </motion.button>
          <motion.button whileTap={{ scale: 0.97 }} type="button"
            disabled={importingCsv}
            onClick={() => fileInputRef.current?.click()}
            className={`text-sm font-medium ${theme.surface} border ${theme.border} px-3 py-2 rounded-xl disabled:opacity-60`}>
            {importingCsv ? "Importing…" : "Import transactions (CSV)"}
          </motion.button>
          <input ref={fileInputRef} type="file" accept=".csv,text/csv" className="hidden"
            onChange={e => { handleCsvFile(e.target.files?.[0]); e.target.value = ""; }} />
          <PdfExportDropdown
            exportingPdf={exportingPdf} setExportingPdf={setExportingPdf}
            theme={theme} darkMode={darkMode} toast={toast} />
        </div>
        <div className={`text-xs ${theme.textSubtle}`}>
          CSV columns: date, merchant, category, amount, account, note, pending.
          On import, the account column is matched to your existing accounts by name; unknown names import as manual rows.
        </div>

        {/* ── Full data backup (.cvn) ─────────────────────────────
            User-owned backup / migration file. Contains every table
            (transactions, categories, budgets, goals, notes, bills,
            loans, assets, reconciliations, investments, automation
            rules, settings + receipt attachments). Excludes account
            identity (email, google_id, role) and per-server state
            (Plaid tokens, push subs, webauthn creds).
            Optional passphrase → AES-256-GCM at rest. */}
        <div className={`border-t ${theme.border} pt-3 mt-3 space-y-2`}>
          <div>
            <div className="text-sm font-semibold">Back up everything (.cvn)</div>
            <div className={`text-xs ${theme.textSubtle}`}>
              Downloads a single <span className="font-mono">.cvn</span> file with your entire Coinvane instance — transactions, budgets, goals, notes, bills, loans, assets, receipts, settings. Portable to another Coinvane server. Sign-in identity, Plaid tokens, and device sessions are deliberately excluded.
            </div>
          </div>
          <BackupExportPanel theme={theme} darkMode={darkMode} toast={toast} />
          <BackupImportPanel theme={theme} darkMode={darkMode} toast={toast} />
        </div>

        {/* ── Quicken / MS Money / Mint migration ── */}
        <div className={`border-t ${theme.border} pt-3 mt-3 space-y-2`}>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <div className="text-sm font-semibold">Import from Quicken / MS Money / Mint / bank export</div>
              <div className={`text-xs ${theme.textSubtle}`}>
                Accepts .QIF, .OFX, .QFX, or .MNY (Microsoft Money). Password-locked .mny files are unlocked automatically via sunriise. Leave the picker on <em>auto-detect</em> and Coinvane will prompt you per-account for anything the file names.
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={quickenAccountId} onChange={e => setQuickenAccountId(e.target.value)}
              className={`text-sm ${theme.inputBg} border ${theme.border} px-3 py-2 rounded-xl focus:outline-none focus:border-violet-500`}>
              <option value="">— auto-detect from file —</option>
              {accounts.map(a => (
                <option key={a.id} value={a.id}>Bind everything to: {a.name}</option>
              ))}
            </select>
            <motion.button whileTap={{ scale: 0.97 }} type="button"
              disabled={importingQuicken}
              onClick={() => quickenInputRef.current?.click()}
              className={`text-sm font-medium ${theme.surface} border ${theme.border} px-3 py-2 rounded-xl disabled:opacity-60`}>
              {importingQuicken ? "Importing…" : "Import QIF / OFX / QFX / MNY"}
            </motion.button>
            <input ref={quickenInputRef} type="file"
              accept=".qif,.ofx,.qfx,.mny,application/x-ofx,application/x-msmoney,text/plain"
              className="hidden"
              onChange={e => { handleQuickenFile(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
        </div>
      </div>

      <ImportPreviewSheet
        open={!!importPreview}
        preview={importPreview}
        accounts={accounts}
        theme={theme} darkMode={darkMode}
        onClose={() => setImportPreview(null)}
        onConfirm={async (mapping) => {
          const submit = importPreview.onSubmit;
          setImportPreview(null);
          setImportingQuicken(true);
          try { await submit(mapping); }
          finally { setImportingQuicken(false); }
        }} />

      {/* ── Tax categories ── */}
      <TaxCategoriesPanel theme={theme} darkMode={darkMode} toast={toast} />

      {/* ── Custom reports ── */}
      <CustomReportsPanel theme={theme} darkMode={darkMode} toast={toast} />

      {/* ── Credit-transactions-in-category-budgets toggle ──
           Sits directly above the Sharing card per user spec. */}
      <CreditInBudgetsToggle theme={theme} darkMode={darkMode} user={user} toast={toast} refreshUser={onUpdate} />

      {/* ── Sharing (joint accounts) — owner-only ── */}
      {!user?.is_guest_only && (
        <JointSharingSection theme={theme} darkMode={darkMode} user={user} toast={toast} refreshUser={onUpdate} />
      )}

      {/* ── Danger zone ── */}
      <div className={`${theme.surface} border ${darkMode ? "border-rose-500/30" : "border-rose-200"} rounded-2xl p-5 space-y-4`}>
        <h3 className={`font-semibold ${darkMode ? "text-rose-400" : "text-rose-600"}`}>Danger zone</h3>

        <div>
          <div className={`text-xs ${theme.textSubtle} mb-2`}>
            Clearing merchant rules removes every "always categorize X as Y" rule you've set.
            App-shipped defaults (none currently) are preserved.
          </div>
          <motion.button whileTap={{ scale: 0.97 }} type="button"
            onClick={() => setConfirmClear(true)}
            className={`text-sm font-semibold px-3 py-2 rounded-xl ${darkMode ? "bg-rose-500/15 text-rose-300 border border-rose-500/30" : "bg-rose-50 text-rose-700 border border-rose-200"}`}>
            Clear all merchant rules
          </motion.button>
        </div>

        {/* Clear all data — nuclear. Wipes every user_id-scoped row,
            revokes Plaid, deletes attachments. Requires typing the
            user's email to arm. Uses an inline confirm form rather than
            ConfirmDialog because the typed-email pattern needs the
            control state to live with the button. */}
        <div className={`pt-3 border-t ${darkMode ? "border-rose-500/20" : "border-rose-200"}`}>
          <div className={`text-xs ${theme.textSubtle} mb-2`}>
            <span className={`font-semibold ${darkMode ? "text-rose-400" : "text-rose-600"}`}>Clear all data</span> — deletes every account,
            transaction, budget, goal, note, category, holding, bill, loan, saved
            report, asset, and attachment tied to your login, and revokes every
            Plaid connection. Your login itself stays so you can start fresh.
            This cannot be undone.
          </div>
          {!clearDataOpen ? (
            <motion.button whileTap={{ scale: 0.97 }} type="button"
              onClick={() => { setClearDataOpen(true); setClearDataTyped(""); }}
              className={`text-sm font-semibold px-3 py-2 rounded-xl ${darkMode ? "bg-rose-500/15 text-rose-300 border border-rose-500/30" : "bg-rose-50 text-rose-700 border border-rose-200"}`}>
              Clear all data…
            </motion.button>
          ) : (
            <div className={`p-3 rounded-xl border ${darkMode ? "bg-rose-500/5 border-rose-500/30" : "bg-rose-50 border-rose-200"} space-y-2`}>
              <div className={`text-xs ${darkMode ? "text-rose-300" : "text-rose-700"}`}>
                Type your email <span className="font-mono font-semibold">{user?.email}</span> to confirm.
              </div>
              <input
                autoFocus
                type="email"
                value={clearDataTyped}
                onChange={e => setClearDataTyped(e.target.value)}
                placeholder={user?.email || "your@email"}
                className={`w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-rose-500`} />
              <div className="flex gap-2">
                <button type="button" onClick={() => { setClearDataOpen(false); setClearDataTyped(""); }}
                  disabled={clearingAllData}
                  className={`flex-1 py-2 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>
                  Cancel
                </button>
                <motion.button whileTap={{ scale: 0.97 }} type="button"
                  disabled={clearingAllData || clearDataTyped.trim().toLowerCase() !== String(user?.email || "").toLowerCase()}
                  onClick={async () => {
                    setClearingAllData(true);
                    try {
                      await api.clearMyData(clearDataTyped.trim());
                      toast?.("All data cleared", "success");
                      // Refresh everything so the UI reflects the empty state.
                      // Any in-flight caches on the client stale-out; a
                      // localStorage reset would be more thorough, but the
                      // user might have preferences worth keeping.
                      refreshAll();
                      setClearDataOpen(false);
                      setClearDataTyped("");
                    } catch (e) {
                      toast?.("Failed: " + (e.message || ""), "error");
                    } finally { setClearingAllData(false); }
                  }}
                  className={`flex-1 py-2 rounded-xl text-sm font-semibold text-white bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed`}>
                  {clearingAllData ? "Clearing…" : "Yes — clear my data"}
                </motion.button>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmClear}
        onCancel={() => !clearing && setConfirmClear(false)}
        onConfirm={async () => {
          setClearing(true);
          try {
            const r = await api.clearMerchantRules();
            toast?.(`Deleted ${r.deleted} rule${r.deleted === 1 ? "" : "s"}`, "success");
            setConfirmClear(false);
          } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
          finally { setClearing(false); }
        }}
        theme={theme} darkMode={darkMode}
        busy={clearing}
        title="Clear all merchant rules?"
        message="Every per-merchant categorization rule you've created will be removed. Existing transactions keep their current category — only future auto-categorization is affected."
        confirmLabel="Clear rules"
      />
    </div>
  );
}

// ─── Credit-transactions-in-category-budgets toggle ───────────────────────────
// Historical Coinvane behavior excludes credit-card swipes from category
// budgets so a $50 grocery swipe + the eventual $50 card payment don't
// both hit the "Groceries" budget. When this toggle is on, credit swipes
// DO count toward category budgets — and every credit-account row in
// budget-transaction lists is flagged with a rose (Credit) pill so the
// user sees which rows the toggle brought in. Sits above Joint Sharing
// in Settings; unaffected by joint-context (both owner and guest see it
// as their own actor preference).
function CreditInBudgetsToggle({ theme, darkMode, user, toast, refreshUser }) {
  const [saving, setSaving] = useState(false);
  // Narrow refresh — flipping this toggle changes how Budgets compute
  // spent (credit-card rows in/out). refreshBudgets refetches budgets
  // + trackers + suggestions, which is all that depends on the flag.
  // useAuth is separate — refreshUser() refetches /me.
  const { refreshBudgets } = useData();
  const on = !!user?.include_credit_in_budgets;
  const flip = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await api.updateMe({ include_credit_in_budgets: !on });
      await refreshUser?.();
      // Fire-and-forget — spent totals recompute from the refreshed
      // /budgets/summary response even if this hasn't landed yet.
      refreshBudgets?.();
      toast?.(!on ? "Credit transactions now count toward category budgets" : "Credit transactions excluded from category budgets", "success");
    } catch (e) {
      toast?.("Failed: " + (e?.message || "unknown error"), "error");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={`${theme.surface} border ${theme.border} rounded-2xl p-5`}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="font-semibold">Include credit-card transactions in category budgets</h3>
          <p className={`text-xs ${theme.textSubtle} mt-1 leading-relaxed`}>
            When on, credit-card swipes count toward category-budget spent and appear in each budget's transaction list marked <span className={`inline-block align-middle px-1.5 py-[1px] rounded-full text-[10px] font-semibold ${darkMode ? "bg-rose-500/20 text-rose-300" : "bg-rose-100 text-rose-600"}`}>Credit</span>. Off by default so a swipe + the card payment don't both hit the same budget.
          </p>
        </div>
        <Toggle checked={on} darkMode={darkMode} onChange={flip} disabled={saving} />
      </div>
    </div>
  );
}

function JointSharingSection({ theme, darkMode, user, toast, refreshUser }) {
  const [enabling, setEnabling] = useState(false);
  const [shares, setShares] = useState([]);
  const [invitations, setInvitations] = useState([]);
  const [auditRows, setAuditRows] = useState([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [invitePerm, setInvitePerm] = useState("editor");
  const [inviting, setInviting] = useState(false);
  const load = async () => {
    try {
      const r = await api.jointListShares();
      setShares(r.shares || []); setInvitations(r.invitations || []); setAuditRows(r.audit || []);
    } catch { /* section is hidden when disabled; ignore */ }
  };
  useEffect(() => { if (user?.joint_enabled) load(); }, [user?.joint_enabled]);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  return (
    <div className={`${theme.surface} border ${theme.border} rounded-2xl p-5 space-y-4`}>
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-semibold">Sharing (joint accounts)</h3>
          <p className={`text-xs ${theme.textSubtle} mt-0.5`}>Invite people by email to view or edit your instance.</p>
        </div>
        <button
          type="button"
          disabled={enabling}
          onClick={async () => {
            if (enabling) return;
            const target = !user.joint_enabled;
            setEnabling(true);
            try {
              // eslint-disable-next-line no-console
              console.log("[joint] toggle →", target);
              const r = await api.jointToggle(target);
              // eslint-disable-next-line no-console
              console.log("[joint] toggle response", r);
              await refreshUser?.();
              toast?.(target ? "Sharing enabled" : "Sharing disabled", "success");
            } catch (e) {
              // eslint-disable-next-line no-console
              console.error("[joint] toggle failed:", e);
              toast?.("Failed to toggle sharing: " + (e?.message || "unknown error"), "error");
            } finally {
              setEnabling(false);
            }
          }}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed ${user.joint_enabled ? "bg-rose-500/10 text-rose-500" : "bg-violet-500 text-white hover:bg-violet-600"}`}>
          {enabling ? "…" : (user.joint_enabled ? "Disable" : "Enable")}
        </button>
      </div>

      {user.joint_enabled && (
        <>
          {/* ── Invite form ── */}
          <form onSubmit={async (e) => {
            e.preventDefault();
            if (inviting) return;
            const email = inviteEmail.trim().toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast?.("Enter a valid email", "error"); return; }
            setInviting(true);
            try {
              const r = await api.jointInvite(email, invitePerm);
              toast?.(r.email_sent ? `Invitation sent to ${email}` : `Invitation created (email is disabled — share the link manually)`, "success");
              setInviteEmail(""); await load();
            } catch (e) { toast?.("Failed: " + (e.message || ""), "error"); }
            finally { setInviting(false); }
          }} className="flex items-end gap-2">
            <div className="flex-1">
              <label className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Invite by email</label>
              <input value={inviteEmail} onChange={e => setInviteEmail(e.target.value)}
                placeholder="partner@example.com" className={inputCls} type="email" />
            </div>
            <select value={invitePerm} onChange={e => setInvitePerm(e.target.value)}
              className={`px-2.5 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm`}>
              <option value="editor">Editor</option>
              <option value="viewer">Viewer</option>
            </select>
            <button type="submit" disabled={inviting}
              className="px-4 py-2 rounded-xl bg-violet-500 text-white text-sm font-semibold disabled:opacity-50">
              Invite
            </button>
          </form>

          {/* ── Active shares (allowlist) ── */}
          <div>
            <div className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-2`}>Shared users ({shares.length})</div>
            {shares.length === 0 && <p className={`text-xs ${theme.textSubtle}`}>No shared users yet.</p>}
            <div className="space-y-2">
              {shares.map(s => (
                <div key={s.id} className={`flex items-center justify-between p-3 rounded-xl border ${theme.border}`}>
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{s.guest_name || s.guest_email}</div>
                    <div className={`text-[11px] ${theme.textSubtle} truncate`}>
                      {s.guest_email}{s.is_guest_only ? " · guest-only" : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <select value={s.permissions}
                      onChange={async e => {
                        try { await api.jointUpdatePermissions(s.id, e.target.value); toast?.("Permissions updated", "success"); await load(); }
                        catch (err) { toast?.("Failed: " + (err.message || ""), "error"); }
                      }}
                      className={`text-xs px-2 py-1 ${theme.inputBg} border ${theme.border} rounded-lg`}>
                      <option value="editor">Editor</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <button
                      onClick={async () => {
                        if (!window.confirm(`Remove ${s.guest_email}'s access?`)) return;
                        try { await api.jointRevokeShare(s.id); toast?.("Access removed", "success"); await load(); }
                        catch (err) { toast?.("Failed: " + (err.message || ""), "error"); }
                      }}
                      className="text-[11px] px-2 py-1 rounded-lg text-rose-500 hover:bg-rose-500/10">
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* ── Pending invitations ── */}
          {invitations.length > 0 && (
            <div>
              <div className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-2`}>Pending invitations ({invitations.length})</div>
              <div className="space-y-2">
                {invitations.map(inv => (
                  <div key={inv.id} className={`flex items-center justify-between p-3 rounded-xl border ${theme.border}`}>
                    <div className="min-w-0">
                      <div className="text-sm truncate">{inv.invitee_email}</div>
                      <div className={`text-[11px] ${theme.textSubtle}`}>
                        {inv.permissions} · expires {new Date(inv.expires_at).toLocaleDateString()}
                      </div>
                    </div>
                    <button
                      onClick={async () => {
                        try { await api.jointRevokeInvitation(inv.id); toast?.("Invitation revoked", "success"); await load(); }
                        catch (err) { toast?.("Failed: " + (err.message || ""), "error"); }
                      }}
                      className="text-[11px] px-2 py-1 rounded-lg text-rose-500 hover:bg-rose-500/10">
                      Cancel
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── Audit log (inline per user's spec) ── */}
          <div>
            <div className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-2`}>Audit log</div>
            {auditRows.length === 0 && <p className={`text-xs ${theme.textSubtle}`}>No shared activity yet.</p>}
            <div className={`max-h-64 overflow-y-auto rounded-xl border ${theme.border} divide-y ${theme.divide}`}>
              {auditRows.map(a => (
                <div key={a.id} className="px-3 py-2 text-xs flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate">
                      <span className="font-medium">{a.actor_name || a.actor_email}</span>
                      <span className={`ml-1.5 ${theme.textSubtle}`}>{a.action}{a.target_type ? ` · ${a.target_type}${a.target_id ? "#" + a.target_id : ""}` : ""}</span>
                    </div>
                  </div>
                  <div className={`text-[10px] ${theme.textSubtle} flex-shrink-0`}>{new Date(a.at).toLocaleString()}</div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export { SettingsPanel, UsersPanel };
