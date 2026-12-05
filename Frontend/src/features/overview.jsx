// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Overview / KPI feature — the dashboard tab and every chart card it
// renders. Extracted verbatim from App.jsx; prop signatures unchanged.
//
// What lives here (in source order below):
//   NET_PERIODS           — the ALL / MTD / YTD / 1M / 3M / 1Y chip set
//                           used by NetWorthChart's own range picker.
//                           (KpiPeriodChips in components/nav.jsx owns
//                           a parallel KPI_PERIODS for the other cards.)
//   NetWorthChart         — the hero / desktop-card net-worth line
//                           chart with range selector.
//   MobileSpendingPulse   — mobile-only "spending vs last period" KPI
//                           built off the byCategory + cashflow data.
//   MobileInsights        — mobile-only recent-notifications + budget
//                           quick-glance strip.
//   CashflowCard          — desktop income/expense bar chart with
//                           optional dashed forecast extension
//                           (Sparkles toggle). Owns the
//                           OneOffAdjustmentSheet trigger.
//   OneOffAdjustmentSheet — bottom-sheet / modal for adding a +/-
//                           future amount to the cashflow forecast
//                           (client-side only, not persisted).
//   SpendingByCategoryCard — desktop category pie + legend.
//   KpiFullscreenModal    — the portal-rendered expanded view that
//                           SpendingByCategoryCard / CashflowCard /
//                           NetWorthChart open when the user hits
//                           the expand button.
//   OverviewTab           — the dashboard tab itself; wires the hero
//                           + Quick Access grid + the KPI cards +
//                           Recent Transactions strip.
//
// Public export: OverviewTab (sole external consumer: Shell).
// Everything else stays internal.

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import {
  PieChart as PieChartIcon, Target, TrendingUp, FileText, X,
  Wallet, CreditCard, DollarSign, ArrowUpRight, Briefcase, AlertCircle,
  Plus, Sparkles, ChevronRight, Split,
} from "lucide-react";
import {
  PieChart, Pie, Cell, ResponsiveContainer, AreaChart, Area,
  XAxis, YAxis, Tooltip,
} from "recharts";
import { useAuth } from "../hooks/useAuth.js";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import { fmt, fmtShort, kpiRangeToDates , todayLocal } from "../utils/format.js";
import { CAT_ICONS, CAT_COLORS } from "../constants/categories.js";
import { AnimatedNumber, KpiCard } from "../components/primitives.jsx";
import {
  PendingPill, TransferPill, ReceiptMarker, AutomationErrorPill,
} from "../components/pills.jsx";
import { KpiPeriodChips } from "../components/nav.jsx";
import { Sheet } from "../components/Sheet.jsx";

// ─── Net Worth Chart (with MTD/YTD/1M/3M/1Y/ALL selector) ────────────────────
const NET_PERIODS = [
  { id: "all", label: "ALL" },
  { id: "mtd", label: "MTD" },
  { id: "ytd", label: "YTD" },
  { id: "1m",  label: "1M"  },
  { id: "3m",  label: "3M"  },
  { id: "1y",  label: "1Y"  },
];

function NetWorthChart({ theme, darkMode, variant = "hero" }) {
  // variant "hero"  → mobile-style gradient card
  // variant "card"  → desktop surface card
  const [range, setRange] = useState("all");
  const [data, setData] = useState({ points: [], current: 0 });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getNetWorthHistory(range)
      .then(r => { if (!cancelled) { setData(r); setLoading(false); } })
      .catch(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [range]);

  const points = data.points || [];
  const first = points[0]?.net ?? 0;
  const last = points[points.length - 1]?.net ?? data.current ?? 0;
  const delta = last - first;
  const deltaUp = delta >= 0;
  const min = points.length ? Math.min(...points.map(p => p.net)) : 0;
  const max = points.length ? Math.max(...points.map(p => p.net)) : 0;
  const padding = Math.max((max - min) * 0.1, 100);

  // Detect multi-year spans so the x-axis tick formatter shows a short
  // year suffix ("12-05 '26") instead of ambiguous "12-05" when the
  // chart crosses New Year's. Especially visible on ALL / 1Y ranges.
  const dateYears = new Set();
  for (const p of points) {
    const y = (p.date || "").slice(0, 4);
    if (y) dateYears.add(y);
  }
  const netMultiYear = dateYears.size > 1;
  const netTickFormatter = d => {
    const base = String(d || "").slice(5);  // "MM-DD"
    if (!netMultiYear) return base;
    const yy = String(d || "").slice(2, 4); // "26"
    return `${base} '${yy}`;
  };

  const isHero = variant === "hero";

  // Period chip pill row
  const chips = (
    <div className={`flex items-center gap-1 p-1 rounded-full overflow-x-auto no-scrollbar ${
      isHero ? "bg-white/15 backdrop-blur-sm" : (darkMode ? "bg-slate-800" : "bg-slate-100")
    }`}>
      {NET_PERIODS.map(p => {
        const active = range === p.id;
        return (
          <button key={p.id} onClick={() => setRange(p.id)}
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap transition ${
              active
                ? (isHero ? "bg-white text-violet-700" : "bg-violet-500 text-white")
                : (isHero ? "text-white/85" : theme.textMuted)
            }`}>
            {p.label}
          </button>
        );
      })}
    </div>
  );

  const tipStyle = {
    borderRadius: "12px",
    border: `1px solid ${theme.tooltipBorder}`,
    backgroundColor: theme.tooltipBg,
    color: darkMode ? "#f1f5f9" : "#0f172a",
    fontSize: 12,
  };

  if (isHero) {
    return (
      <div className="relative rounded-3xl bg-gradient-to-br from-violet-400 via-violet-500 to-violet-700 p-5 text-white shadow-xl shadow-violet-500/30 overflow-hidden">
        <div className="relative">
          <div className="text-[11px] font-semibold uppercase tracking-[0.14em] opacity-90">Net Worth</div>
          <div className="text-[40px] leading-none font-bold mt-1.5 tracking-tight private-amount" tabIndex={0}>
            <AnimatedNumber value={last} format={fmt} />
          </div>
          <div className="flex items-center gap-2 mt-2.5">
            <div className="flex items-center gap-0.5 px-2 py-0.5 rounded-full text-xs font-semibold bg-white/25 backdrop-blur-sm private-amount" tabIndex={0}>
              <ArrowUpRight className={`w-3.5 h-3.5 ${deltaUp ? "" : "rotate-90"}`} />
              {deltaUp ? "+" : ""}{fmtShort(delta)}
            </div>
            <span className="text-xs opacity-85">over {range.toUpperCase()}</span>
          </div>
        </div>
        <div className="relative h-24 -mx-5 -mb-5 mt-4 private-chart" tabIndex={0}>
          {points.length > 1 ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={points} margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id="heroNetFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%"   stopColor="#fff" stopOpacity={0.45} />
                    <stop offset="100%" stopColor="#fff" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <YAxis hide domain={[min - padding, max + padding]} />
                <Area type="monotone" dataKey="net" stroke="#fff" strokeWidth={2}
                      fill="url(#heroNetFill)" isAnimationActive={!loading} />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full flex items-center justify-center text-xs opacity-70">
              {loading ? "Loading…" : "Not enough history yet"}
            </div>
          )}
        </div>
        <div className="relative mt-3">{chips}</div>
      </div>
    );
  }

  // Desktop card variant
  return (
    <motion.div variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0 } }}
      className={`${theme.surface} rounded-2xl border ${theme.border} p-5`}>
      <div className="flex items-start justify-between mb-3 gap-4 flex-wrap">
        <div>
          <h3 className="font-semibold">Net Worth</h3>
          <div className="text-3xl font-bold mt-1 private-amount" tabIndex={0}>
            <AnimatedNumber value={last} format={fmt} />
          </div>
          <div className={`text-xs mt-1 flex items-center gap-1.5 ${deltaUp ? "text-emerald-500" : "text-rose-500"}`}>
            <ArrowUpRight className={`w-3.5 h-3.5 ${deltaUp ? "" : "rotate-90"}`} />
            <span className="font-semibold private-amount" tabIndex={0}>{deltaUp ? "+" : ""}{fmt(delta)}</span>
            <span className={theme.textSubtle}>over {range.toUpperCase()}</span>
          </div>
        </div>
        {chips}
      </div>
      <div className="h-52 private-chart" tabIndex={0}>
        {points.length > 1 ? (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points}>
              <defs>
                <linearGradient id="netFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%"   stopColor="#10b981" stopOpacity={0.35} />
                  <stop offset="100%" stopColor="#10b981" stopOpacity={0} />
                </linearGradient>
              </defs>
              <XAxis dataKey="date" tick={{ fontSize: 11 }} stroke={theme.chartAxis}
                     tickFormatter={netTickFormatter} minTickGap={40} />
              <YAxis tick={{ fontSize: 11 }} stroke={theme.chartAxis}
                     tickFormatter={fmtShort} domain={[min - padding, max + padding]} />
              <Tooltip contentStyle={tipStyle} formatter={v => fmt(v)} />
              <Area type="monotone" dataKey="net" stroke="#10b981" strokeWidth={2}
                    fill="url(#netFill)" isAnimationActive={!loading} />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div className={`h-full flex items-center justify-center text-sm ${theme.textSubtle}`}>
            {loading ? "Loading…" : "Not enough history yet — sync more transactions"}
          </div>
        )}
      </div>
    </motion.div>
  );
}

// ─── Mobile Spending Pulse (hero summary card) ────────────────────────────────
function MobileSpendingPulse({ byCategory, cashflow, theme, darkMode }) {
  const lastMonth = cashflow?.[cashflow.length - 1];
  const thisSpend = Number(lastMonth?.spending || 0);
  const prevSpend = Number(cashflow?.[cashflow.length - 2]?.spending || 0);
  const delta = thisSpend - prevSpend;
  const down = delta <= 0;

  const totalCat = byCategory.reduce((s, c) => s + Number(c.total || 0), 0) || 1;
  const FALLBACK = ["#10b981","#f59e0b","#8b5cf6","#3b82f6","#ec4899"];
  const top = byCategory.slice(0, 5).map((c, i) => ({
    name: c.category,
    value: Number(c.total || 0),
    pct: (Number(c.total || 0) / totalCat) * 100,
    color: CAT_COLORS[c.category] || FALLBACK[i % FALLBACK.length],
  }));

  return (
    <div className={`${theme.surface} rounded-3xl border ${theme.border} p-5 shadow-sm`}>
      <div className="flex items-end justify-between mb-3">
        <div>
          <div className={`text-[11px] font-semibold uppercase tracking-[0.12em] ${theme.textSubtle}`}>This Month</div>
          <div className="text-2xl font-bold mt-1 private-amount" tabIndex={0}>
            <AnimatedNumber value={thisSpend} format={fmt} />
          </div>
        </div>
        {top.length > 0 && (
          <div className={`flex items-center gap-0.5 text-xs font-semibold px-2 py-1 rounded-full private-amount ${
            down ? (darkMode ? "bg-emerald-500/15 text-emerald-400" : "bg-emerald-50 text-emerald-700")
                 : (darkMode ? "bg-rose-500/15 text-rose-400" : "bg-rose-50 text-rose-700")
          }`} tabIndex={0}>
            <ArrowUpRight className={`w-3 h-3 ${down ? "rotate-90" : ""}`} />
            {down ? "" : "+"}{fmtShort(delta)}
          </div>
        )}
      </div>

      {top.length > 0 ? (
        <>
          <div className={`flex h-2.5 rounded-full overflow-hidden private-chart ${darkMode ? "bg-slate-800" : "bg-slate-100"}`} tabIndex={0}>
            {top.map((c, i) => (
              <motion.div key={c.name}
                initial={{ width: 0 }}
                animate={{ width: `${c.pct}%` }}
                transition={{ duration: 1, delay: i * 0.05, ease: [0.22, 1, 0.36, 1] }}
                style={{ background: c.color }} />
            ))}
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 mt-4">
            {top.slice(0, 4).map(c => (
              <div key={c.name} className="flex items-center gap-2 text-xs">
                <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: c.color }} />
                <span className={`flex-1 truncate ${theme.textMuted}`}>{c.name}</span>
                <span className="font-semibold private-amount" tabIndex={0}>{fmtShort(c.value)}</span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <div className={`text-sm ${theme.textSubtle} text-center py-4`}>Connect a bank to see your spending pulse.</div>
      )}
    </div>
  );
}

// ─── Mobile Insights (conversational cards) ───────────────────────────────────
function MobileInsights({ cashflow, budgets, theme, darkMode }) {
  const insights = [];
  const last = cashflow?.[cashflow.length - 1];
  const prev = cashflow?.[cashflow.length - 2];
  if (last && prev) {
    const lastSpend = Number(last.spending || 0);
    const prevSpend = Number(prev.spending || 0);
    const lastIncome = Number(last.income || 0);
    if (lastSpend < prevSpend && prevSpend > 0) {
      insights.push({
        title: "Spending is down",
        body: `You've spent ${fmtShort(prevSpend - lastSpend)} less than last month — nice work.`,
        icon: TrendingUp, color: "emerald",
      });
    }
    if (lastIncome > lastSpend && lastIncome > 0) {
      insights.push({
        title: "You're in the green",
        body: `Saving roughly ${fmtShort(lastIncome - lastSpend)} this month.`,
        icon: DollarSign, color: "sky",
      });
    }
  }
  const over = (budgets || []).filter(b => Number(b.spent) > Number(b.amount));
  if (over.length > 0) {
    insights.push({
      title: `${over.length} budget${over.length > 1 ? "s" : ""} over limit`,
      body: `${over[0].category}${over.length > 1 ? ` and ${over.length - 1} more` : ""} need a look.`,
      icon: AlertCircle, color: "amber",
    });
  }
  if (insights.length === 0) return null;

  const palette = {
    emerald: { bg: darkMode ? "bg-emerald-500/15" : "bg-emerald-50", text: "text-emerald-600 dark:text-emerald-400", strip: "bg-emerald-500" },
    sky:     { bg: darkMode ? "bg-sky-500/15"     : "bg-sky-50",     text: "text-sky-600 dark:text-sky-400",         strip: "bg-sky-500"     },
    amber:   { bg: darkMode ? "bg-amber-500/15"   : "bg-amber-50",   text: "text-amber-600 dark:text-amber-400",     strip: "bg-amber-500"   },
  };

  return (
    <div className="space-y-2">
      {insights.slice(0, 3).map((ins, i) => {
        const c = palette[ins.color];
        const Icon = ins.icon;
        return (
          <motion.div key={i} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.05 }}
            className={`${theme.surface} rounded-2xl border ${theme.border} p-3.5 flex gap-3 items-start relative overflow-hidden`}>
            <div className={`absolute left-0 top-0 bottom-0 w-1 ${c.strip}`} />
            <div className={`w-9 h-9 rounded-full flex-shrink-0 flex items-center justify-center ${c.bg} ml-1.5`}>
              <Icon className={`w-4 h-4 ${c.text}`} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-sm">{ins.title}</div>
              <div className={`text-xs mt-0.5 private-amount ${theme.textMuted}`} tabIndex={0}>{ins.body}</div>
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}

// ─── Cashflow card ────────────────────────────────────────────────────────────
// Desktop-only KPI (mobile has its own MobileSpendingPulse). Owns its
// period-chip state and re-fetches on chip change. When `expanded` is
// true, the chart body swells to fill the fullscreen modal.
function CashflowCard({ theme, darkMode, expanded, onExpand, showForecast, onForecastToggle }) {
  const [range, setRange] = useState("1y");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [showAddOneOff, setShowAddOneOff] = useState(false);
  // Number of forecast months to request. Capped at 3 across both the
  // compact and expanded views — beyond a quarter the projection is
  // dominated by uncertainty (bill amount drift, salary changes) and
  // stops being useful.
  const forecastMonths = showForecast ? 3 : 0;
  const reload = useCallback(() => {
    let alive = true;
    setLoading(true);
    api.getCashflow({ ...kpiRangeToDates(range), ...(forecastMonths ? { forecastMonths } : {}) })
      .then(r => { if (alive) { setRows(Array.isArray(r) ? r : []); setLoading(false); } })
      .catch(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [range, forecastMonths]);
  useEffect(() => { return reload(); }, [reload]);
  // Split each month into (income, spending) + (forecastIncome,
  // forecastSpending). Recharts renders both series with different
  // stroke styles so past + future read as one continuous shape.
  // Detect whether the data spans multiple calendar years. If yes, the
  // x-axis tick formatter below swaps from "MM" to "MM 'YY" so Dec 2026
  // and Jan 2027 don't both read as unlabelled "12" / "01" with no
  // indication they're different years.
  const years = new Set();
  for (const c of rows) {
    const y = (c.month || "").slice(0, 4);
    if (y) years.add(y);
  }
  const multiYear = years.size > 1;
  const data = rows.map(c => {
    const isForecast = !!c.forecast;
    const ym = c.month || "";
    // When data spans multiple years, surface the year as a two-digit
    // suffix ("01 '27") so the x-axis stays readable without doubling
    // the tick width.
    const label = multiYear && ym.length >= 7
      ? `${ym.slice(5)} '${ym.slice(2, 4)}`
      : (ym.slice(5) || ym);
    return {
      month: label,
      income: isForecast ? null : Number(c.income),
      spending: isForecast ? null : Number(c.spending),
      forecastIncome:   isForecast ? Number(c.income)   : null,
      forecastSpending: isForecast ? Number(c.spending) : null,
      _forecast: isForecast,
    };
  });
  // For a seamless join between historic and forecast, duplicate the
  // last historic point into the forecast series so its dashed line
  // starts from that vertex (otherwise Recharts leaves a gap).
  const bridgeIdx = data.findIndex(d => d._forecast);
  if (bridgeIdx > 0) {
    const prev = data[bridgeIdx - 1];
    prev.forecastIncome   = prev.income;
    prev.forecastSpending = prev.spending;
  }
  const tipStyle = {
    borderRadius: "12px",
    border: `1px solid ${theme.tooltipBorder}`,
    backgroundColor: theme.tooltipBg,
    color: darkMode ? "#f1f5f9" : "#0f172a",
  };
  const chartH = expanded ? "h-[62vh]" : "h-52";
  return (
    <div className={`${theme.surface} rounded-2xl border ${theme.border} p-5`}>
      <div className="flex items-start justify-between gap-3 mb-4 flex-wrap">
        <div>
          <h3 className="font-semibold">Cashflow</h3>
          <p className={`text-xs ${theme.textSubtle}`}>
            Income vs spending
            {showForecast && forecastMonths > 0 && <> · <span className="opacity-70">dashed = forecast</span></>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <KpiPeriodChips range={range} setRange={setRange} theme={theme} darkMode={darkMode} expanded={expanded} exclude={["mtd"]} />
          {/* One-off adjustment: opens the schedule form so the user can
              add an expected inflow / outflow the forecast doesn't know
              about yet. Manual fallback for the auto-forecast. */}
          <button type="button" onClick={() => setShowAddOneOff(true)}
            title="Add a one-off future adjustment"
            className={`hidden lg:inline-flex p-1.5 rounded-lg border ${theme.border} ${theme.hover}`}>
            <Plus className="w-3.5 h-3.5" />
          </button>
          {/* Toggle for the forecast overlay. Persisted to the user row
              so it's remembered across devices. */}
          {onForecastToggle && (
            <button type="button" onClick={onForecastToggle}
              title={showForecast ? "Hide forecast" : "Show forecast"}
              className={`hidden lg:inline-flex p-1.5 rounded-lg border ${theme.border} ${theme.hover} ${
                showForecast ? "text-violet-500" : theme.textMuted
              }`}>
              <Sparkles className="w-3.5 h-3.5" />
            </button>
          )}
          {!expanded && onExpand && (
            <button type="button" onClick={onExpand}
              title="Expand"
              className={`hidden lg:inline-flex p-1.5 rounded-lg border ${theme.border} ${theme.hover}`}>
              <ChevronRight className="w-3.5 h-3.5 -rotate-45" />
            </button>
          )}
        </div>
      </div>
      {data.length > 0 ? (
        <div className={`${chartH} private-chart`} tabIndex={0}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data}>
              <defs>
                <linearGradient id={`gInc-${expanded ? "big" : "small"}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#10b981" stopOpacity={0.3} />
                  <stop offset="100%" stopColor="#10b981" stopOpacity={0} />
                </linearGradient>
                <linearGradient id={`gSpd-${expanded ? "big" : "small"}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f43f5e" stopOpacity={0.3} />
                  <stop offset="100%" stopColor="#f43f5e" stopOpacity={0} />
                </linearGradient>
              </defs>
              <XAxis dataKey="month" tick={{ fontSize: 11 }} stroke={theme.chartAxis} />
              <YAxis tick={{ fontSize: 11 }} stroke={theme.chartAxis} tickFormatter={fmtShort} />
              <Tooltip contentStyle={tipStyle} formatter={v => v == null ? "—" : fmt(v)} />
              <Area type="monotone" dataKey="income"   stroke="#10b981" fill={`url(#gInc-${expanded ? "big" : "small"})`} strokeWidth={2} isAnimationActive={!loading} connectNulls={false} />
              <Area type="monotone" dataKey="spending" stroke="#f43f5e" fill={`url(#gSpd-${expanded ? "big" : "small"})`} strokeWidth={2} isAnimationActive={!loading} connectNulls={false} />
              {showForecast && forecastMonths > 0 && (
                <>
                  <Area type="monotone" dataKey="forecastIncome"   stroke="#10b981" strokeDasharray="5 4" strokeOpacity={0.8} fill="transparent" strokeWidth={2} isAnimationActive={!loading} connectNulls={false} />
                  <Area type="monotone" dataKey="forecastSpending" stroke="#f43f5e" strokeDasharray="5 4" strokeOpacity={0.8} fill="transparent" strokeWidth={2} isAnimationActive={!loading} connectNulls={false} />
                </>
              )}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className={`${chartH} flex items-center justify-center text-sm ${theme.textSubtle}`}>
          {loading ? "Loading…" : "No cashflow data in this range"}
        </div>
      )}
      <OneOffAdjustmentSheet open={showAddOneOff}
        onClose={() => setShowAddOneOff(false)}
        onSaved={() => { setShowAddOneOff(false); reload(); }}
        theme={theme} darkMode={darkMode} />
    </div>
  );
}

// ─── One-off future cashflow adjustment ───────────────────────────────────────
// Manual fallback for the forecast overlay. Creates a scheduled transaction
// with a "[Forecast]" tag so the user can find + delete these later. Uses
// the existing scheduled endpoint — no new backend surface.
function OneOffAdjustmentSheet({ open, onClose, onSaved, theme, darkMode }) {
  const today = todayLocal();
  const [form, setForm] = useState({ date: today, label: "", amount: "", direction: "out" });
  const [saving, setSaving] = useState(false);
  const inputCls = `w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`;

  useEffect(() => {
    if (!open) return;
    setForm({ date: today, label: "", amount: "", direction: "out" });
  }, [open]);

  const save = async () => {
    if (!form.label.trim() || !form.amount) return;
    setSaving(true);
    try {
      const signed = (form.direction === "in" ? 1 : -1) * Math.abs(Number(form.amount));
      await api.createScheduledTransaction({
        date: form.date,
        merchant: `${form.label.trim()} [Forecast]`,
        category: form.direction === "in" ? "Other Income" : "Other",
        amount: signed,
      });
      onSaved?.();
    } catch {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="One-off adjustment" theme={theme}>
      <div className="space-y-3">
        <p className={`text-xs ${theme.textSubtle}`}>
          Add an expected inflow or outflow the forecast doesn't know about.
          Saved as a scheduled transaction; delete it any time.
        </p>
        <div className="grid grid-cols-2 gap-2 p-1 rounded-full bg-slate-100 dark:bg-slate-800">
          {["out", "in"].map(dir => (
            <button key={dir} onClick={() => setForm({ ...form, direction: dir })}
              className={`py-1.5 rounded-full text-xs font-semibold ${
                form.direction === dir
                  ? (dir === "in" ? "bg-violet-500 text-white" : "bg-rose-500 text-white")
                  : "text-slate-500"
              }`}>
              {dir === "in" ? "Inflow" : "Outflow"}
            </button>
          ))}
        </div>
        <div>
          <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Label</label>
          <input value={form.label} onChange={e => setForm({ ...form, label: e.target.value })}
            placeholder="Bonus, refund, one-off bill…" className={inputCls} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Amount</label>
            <input type="number" step="0.01" value={form.amount}
              onChange={e => setForm({ ...form, amount: e.target.value })}
              placeholder="0.00" className={inputCls} />
          </div>
          <div>
            <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider mb-1 block`}>Date</label>
            <input type="date" value={form.date}
              onChange={e => setForm({ ...form, date: e.target.value })}
              className={inputCls} />
          </div>
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose}
            className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.textSubtle}`}>
            Cancel
          </button>
          <button type="button" onClick={save} disabled={saving || !form.label.trim() || !form.amount}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-60">
            {saving ? "Saving…" : "Add"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

// ─── Spending-by-category card ────────────────────────────────────────────────
// Desktop-only, period + sort chip row. Sort options: "largest" (default,
// biggest categories first) and "smallest" for hunt-the-outlier use.
const CAT_KPI_COLORS = ["#10b981","#f59e0b","#8b5cf6","#3b82f6","#ec4899","#64748b","#14b8a6","#f97316"];
function SpendingByCategoryCard({ theme, darkMode, expanded, onExpand }) {
  const [range, setRange] = useState("1m");
  const [sortDir, setSortDir] = useState("largest");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [groupBy, setGroupBy] = useState("category"); // "category" | "group"
  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.getByCategory(kpiRangeToDates(range))
      .then(r => { if (alive) { setRows(Array.isArray(r) ? r : []); setLoading(false); } })
      .catch(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [range]);
  const tipStyle = {
    borderRadius: "12px",
    border: `1px solid ${theme.tooltipBorder}`,
    backgroundColor: theme.tooltipBg,
    color: darkMode ? "#f1f5f9" : "#0f172a",
  };
  const sorted = useMemo(() => {
    let arr;
    if (groupBy === "group") {
      // Roll up leaf categories under their group_name (falling back to
      // the leaf category name for ungrouped rows).
      const agg = new Map();
      for (const r of rows) {
        const key = r.groupName || r.category;
        agg.set(key, (agg.get(key) || 0) + Number(r.total));
      }
      arr = [...agg.entries()].map(([name, value]) => ({ name, value }));
    } else {
      arr = [...rows].map(r => ({ name: r.category, value: Number(r.total) }));
    }
    arr.sort((a, b) => sortDir === "largest" ? b.value - a.value : a.value - b.value);
    return arr.map((r, i) => ({ ...r, color: CAT_KPI_COLORS[i % CAT_KPI_COLORS.length] }));
  }, [rows, sortDir, groupBy]);
  // Detect whether any groups exist to know if we should offer the toggle.
  const hasGroups = useMemo(() => rows.some(r => r.groupName), [rows]);
  const pieData = sorted.slice(0, expanded ? 10 : 6);
  const listData = sorted.slice(0, expanded ? 12 : 4);
  const chartH = expanded ? "h-[52vh]" : "h-36";
  return (
    <div className={`${theme.surface} rounded-2xl border ${theme.border} p-5`}>
      <div className="flex items-start justify-between gap-3 mb-3 flex-wrap">
        <h3 className="font-semibold">Spending by category</h3>
        <div className="flex items-center gap-2">
          <KpiPeriodChips range={range} setRange={setRange} theme={theme} darkMode={darkMode} expanded={expanded} />
          {!expanded && onExpand && (
            <button type="button" onClick={onExpand}
              title="Expand"
              className={`hidden lg:inline-flex p-1.5 rounded-lg border ${theme.border} ${theme.hover}`}>
              <ChevronRight className="w-3.5 h-3.5 -rotate-45" />
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between mb-2 gap-2">
        <div className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider`}>
          {sortDir === "largest" ? "Largest first" : "Smallest first"}
        </div>
        <div className="flex items-center gap-2">
          {hasGroups && (
            <div className={`flex items-center gap-1 p-0.5 rounded-full ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
              <button onClick={() => setGroupBy("category")}
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${groupBy === "category" ? "bg-violet-500 text-white" : theme.textMuted}`}>
                Categories
              </button>
              <button onClick={() => setGroupBy("group")}
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${groupBy === "group" ? "bg-violet-500 text-white" : theme.textMuted}`}>
                Groups
              </button>
            </div>
          )}
          <div className={`flex items-center gap-1 p-0.5 rounded-full ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
            <button onClick={() => setSortDir("largest")}
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${sortDir === "largest" ? "bg-violet-500 text-white" : theme.textMuted}`}>
              Largest
            </button>
            <button onClick={() => setSortDir("smallest")}
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${sortDir === "smallest" ? "bg-violet-500 text-white" : theme.textMuted}`}>
              Smallest
            </button>
          </div>
        </div>
      </div>
      {pieData.length > 0 ? (
        <>
          <div className={`${chartH} private-chart`} tabIndex={0}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%"
                     innerRadius={expanded ? 90 : 35} outerRadius={expanded ? 180 : 62} paddingAngle={2}
                     isAnimationActive={!loading}>
                  {pieData.map((c, i) => <Cell key={i} fill={c.color} />)}
                </Pie>
                <Tooltip contentStyle={tipStyle} formatter={v => fmt(v)} />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="space-y-2 mt-3">
            {listData.map(c => (
              <div key={c.name} className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: c.color }} />
                  <span className={theme.textMuted}>{c.name}</span>
                </span>
                <span className="font-semibold private-amount" tabIndex={0}>{fmt(c.value)}</span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <div className={`${chartH} flex items-center justify-center text-sm ${theme.textSubtle}`}>
          {loading ? "Loading…" : "No spending in this range"}
        </div>
      )}
    </div>
  );
}

// ─── KPI fullscreen modal ─────────────────────────────────────────────────────
// Desktop-only. Wraps a card component in a centered overlay so the chart
// fills most of the viewport. Escape / backdrop click closes.
function KpiFullscreenModal({ kind, onClose, theme, darkMode, showForecast, onForecastToggle }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!kind) return null;
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-6"
      onClick={onClose}>
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
      <div className="relative w-full max-w-5xl max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}>
        <button type="button" onClick={onClose}
          className={`absolute -top-3 -right-3 z-10 w-8 h-8 rounded-full ${theme.surface} border ${theme.border} flex items-center justify-center shadow-lg`}>
          <X className="w-4 h-4" />
        </button>
        {kind === "cashflow" && <CashflowCard theme={theme} darkMode={darkMode} expanded
          showForecast={showForecast} onForecastToggle={onForecastToggle} />}
        {kind === "spending" && <SpendingByCategoryCard theme={theme} darkMode={darkMode} expanded />}
        {kind === "networth" && <NetWorthChart theme={theme} darkMode={darkMode} variant="card" />}
      </div>
    </div>,
    document.body
  );
}

// ─── Overview Tab ─────────────────────────────────────────────────────────────
function OverviewTab({ theme, darkMode, onNavigate }) {
  const { summary, cashflow, byCategory, transactions, budgets } = useData();
  const { user: authUser, refresh: refreshUser } = useAuth();
  const net  = Number(summary?.netWorth   || 0);
  const cash = Number(summary?.cash       || 0);
  const cred = Number(summary?.credit     || 0);
  const inv  = Number(summary?.investment || 0);

  // Desktop KPI expand — "cashflow" | "spending" | "networth" | null.
  // Mobile falls through to inline behaviour (no modal).
  const [expandedKpi, setExpandedKpi] = useState(null);
  // Cashflow forecast visibility — sourced from the user row and toggled
  // via PATCH /auth/me. Local optimistic state so the toggle feels
  // instant; refreshUser syncs the truth after the round trip.
  const [showForecast, setShowForecast] = useState(!!authUser?.show_cashflow_forecast);
  useEffect(() => { setShowForecast(!!authUser?.show_cashflow_forecast); }, [authUser?.show_cashflow_forecast]);
  const toggleForecast = async () => {
    const next = !showForecast;
    setShowForecast(next);
    try {
      await api.updateMe({ show_cashflow_forecast: next });
      refreshUser?.();
    } catch { setShowForecast(!next); }
  };

  return (
    <motion.div initial="hidden" animate="visible" variants={{ visible: { transition: { staggerChildren: 0.06 } } }} className="space-y-4 lg:space-y-6">

      {/* Net Worth hero — mobile (interactive chart with period selector) */}
      <motion.div variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0 } }} className="lg:hidden">
        <NetWorthChart theme={theme} darkMode={darkMode} variant="hero" />
      </motion.div>

      {/* Net Worth chart — desktop (card with period selector).
          Wrapped in a button so tap-anywhere on the card body opens the
          fullscreen modal. The card's own chip clicks stopPropagation so
          they don't also trigger expand. */}
      <div className="hidden lg:block relative group">
        <div onClick={(e) => {
          // Ignore clicks that came from the period chip row.
          if (e.target.closest("button")) return;
          setExpandedKpi("networth");
        }} className="cursor-pointer">
          <NetWorthChart theme={theme} darkMode={darkMode} variant="card" />
        </div>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard label="Cash"         value={cash}        icon={Wallet}      color="emerald" theme={theme} darkMode={darkMode} onClick={() => {}} />
        <KpiCard label="Credit Used"  value={Math.abs(cred)} icon={CreditCard} color="amber" negative theme={theme} darkMode={darkMode} onClick={() => {}} />
        <KpiCard label="Investments"  value={inv}         icon={TrendingUp}  color="sky"    theme={theme} darkMode={darkMode} onClick={() => {}} />
        <KpiCard label="Net Worth"    value={net}         icon={DollarSign}  color="violet" theme={theme} darkMode={darkMode} onClick={() => {}} />
      </div>

      {/* Spending Pulse — mobile only */}
      <motion.div variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0 } }} className="lg:hidden">
        <MobileSpendingPulse byCategory={byCategory} cashflow={cashflow} theme={theme} darkMode={darkMode} />
      </motion.div>

      {/* Insights — mobile only */}
      <motion.div variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0 } }} className="lg:hidden">
        <MobileInsights cashflow={cashflow} budgets={budgets} theme={theme} darkMode={darkMode} />
      </motion.div>

      {/* Charts — desktop only (mobile gets Spending Pulse instead).
          Both cards own their period-chip state and re-fetch on chip
          change; tap anywhere outside the chips or expand button to
          open the fullscreen modal. */}
      <div className="hidden lg:grid lg:grid-cols-3 gap-4">
        <motion.div variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0 } }}
          className="lg:col-span-2">
          <div onClick={(e) => {
            if (e.target.closest("button")) return;
            setExpandedKpi("cashflow");
          }} className="cursor-pointer">
            <CashflowCard theme={theme} darkMode={darkMode}
              onExpand={() => setExpandedKpi("cashflow")}
              showForecast={showForecast} onForecastToggle={toggleForecast} />
          </div>
        </motion.div>

        <motion.div variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0 } }}>
          <div onClick={(e) => {
            if (e.target.closest("button")) return;
            setExpandedKpi("spending");
          }} className="cursor-pointer">
            <SpendingByCategoryCard theme={theme} darkMode={darkMode} onExpand={() => setExpandedKpi("spending")} />
          </div>
        </motion.div>
      </div>

      <KpiFullscreenModal kind={expandedKpi} onClose={() => setExpandedKpi(null)}
        theme={theme} darkMode={darkMode}
        showForecast={showForecast} onForecastToggle={toggleForecast} />

      {/* Quick access */}
      <motion.div variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0 } }}>
        <div className={`text-xs font-semibold ${theme.textSubtle} uppercase tracking-wider mb-2 px-1`}>Quick Access</div>
        <div className="grid grid-cols-3 gap-3">
          {[
            { label: "Budgets",  icon: PieChartIcon, color: darkMode ? "bg-violet-500/15 text-violet-400" : "bg-violet-50 text-violet-600", tab: "budgets" },
            { label: "Goals",    icon: Target,       color: darkMode ? "bg-amber-500/15 text-amber-400"   : "bg-amber-50 text-amber-600",   tab: "goals"   },
            { label: "Notes",    icon: FileText,     color: darkMode ? "bg-sky-500/15 text-sky-400"       : "bg-sky-50 text-sky-600",       tab: "notes"   },
          ].map(item => (
            <motion.button key={item.tab} whileTap={{ scale: 0.95 }} whileHover={{ y: -2 }}
              onClick={() => onNavigate(item.tab)}
              className={`${theme.surface} rounded-2xl border ${theme.border} p-4 text-left`}>
              <div className={`w-10 h-10 rounded-xl ${item.color} flex items-center justify-center mb-2`}>
                <item.icon className="w-5 h-5" />
              </div>
              <div className="font-semibold text-sm">{item.label}</div>
            </motion.button>
          ))}
        </div>
      </motion.div>

      {/* Recent transactions */}
      <motion.div variants={{ hidden: { opacity: 0, y: 20 }, visible: { opacity: 1, y: 0 } }}
        className={`${theme.surface} rounded-2xl border ${theme.border} overflow-hidden`}>
        <div className={`px-5 py-4 border-b ${theme.border} flex items-center justify-between`}>
          <h3 className="font-semibold">Recent transactions</h3>
          <button onClick={() => onNavigate("transactions")} className="text-xs font-medium text-violet-500">View all →</button>
        </div>
        <div className={`divide-y ${theme.divide}`}>
          {transactions.slice(0, 8).map(t => {
            const Icon = CAT_ICONS[t.category] || Briefcase;
            const color = CAT_COLORS[t.category] || "#64748b";
            return (
              <div key={t.id} className={`flex items-center gap-3 px-5 py-3 ${theme.hover} transition-colors`}>
                <div className={`w-9 h-9 rounded-full flex-shrink-0 flex items-center justify-center ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
                  <Icon className="w-4 h-4" style={{ color }} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <div className="font-medium text-sm truncate">{t.merchant}</div>
                    <PendingPill pending={t.pending} darkMode={darkMode} />
                    <TransferPill isTransfer={t.isTransfer} darkMode={darkMode} />
                    <AutomationErrorPill hasError={t.hasAutomationError} darkMode={darkMode} />
                  </div>
                  <div className={`text-xs ${theme.textSubtle}`}>{t.date} · {t.category}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  <ReceiptMarker hasAttachment={t.hasAttachment} />
                  <div className={`font-semibold text-sm private-amount ${
                    t.isTransfer ? "text-sky-500" : Number(t.amount) >= 0 ? "text-emerald-500" : ""
                  }`} tabIndex={0}>
                    {t.isTransfer ? "±" : Number(t.amount) >= 0 ? "+" : "−"}{fmt(Math.abs(Number(t.amount)))}
                  </div>
                </div>
              </div>
            );
          })}
          {transactions.length === 0 && (
            <div className={`px-5 py-8 text-center text-sm ${theme.textSubtle}`}>
              No transactions yet — connect a bank to get started.
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}

export { OverviewTab };
