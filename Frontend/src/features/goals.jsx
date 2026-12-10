// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Goals feature - savings goals with optional account linkage. Linked
// goals refuse manual contributions (goal.saved tracks the linked
// account's balance); unlinked goals accept Add/Withdraw actions.
//
// In source order:
//   GOAL_COLORS    5-colour palette for goal cards
//   GoalsTab       the tab; CRUD + contribute (Add/Withdraw modes)
//
// Public export: GoalsTab (sole external consumer: Shell).

import React, { useState } from "react";
import { motion } from "framer-motion";
import {
  Target, Trash2, Calendar, Link2, Plus, TrendingDown,
} from "lucide-react";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import { useToast, ConfirmDialog } from "../components/overlays.jsx";
import { fmt, parseLocalDate } from "../utils/format.js";
import { Sheet } from "../components/Sheet.jsx";
import { ProgressBar } from "../components/primitives.jsx";
// LoansSection is rendered inside the Goals tab (below the goals list).
import { LoansSection } from "./loans.jsx";

// ─── Goals Tab ────────────────────────────────────────────────────────────────
const GOAL_COLORS = ["bg-emerald-500","bg-sky-500","bg-violet-500","bg-amber-500","bg-rose-500"];

function GoalsTab({ theme, darkMode, toast }) {
  // Goal mutations are isolated to the goals table — contributions
  // adjust goal.saved server-side, never account balances (linked
  // goals refuse manual contributions). refreshGoals is sufficient
  // for create / contribute / delete.
  const { goals, accounts, refreshGoals } = useData();
  // mode: "add" | "withdraw" — direction of the contribution
  const [form, setForm] = useState({ name: "", target: "", saved: "", account_id: "" });
  const [contribFor, setContribFor] = useState(null); // {goal, amount, mode, busy}
  const [toDelete, setToDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    try {
      await api.createGoal({
        name: form.name,
        target: Number(form.target),
        saved: form.account_id ? 0 : Number(form.saved || 0),
        account_id: form.account_id || null,
      });
      setForm({ name: "", target: "", saved: "", account_id: "" });
      refreshGoals();
      toast?.("Goal created", "success");
    } catch { toast?.("Failed to create goal", "error"); }
  };

  const contribute = async (e) => {
    e.preventDefault();
    if (!contribFor) return;
    const raw = Number(contribFor.amount);
    if (!Number.isFinite(raw) || raw <= 0) return toast?.("Enter a positive amount", "error");
    const signed = contribFor.mode === "withdraw" ? -raw : raw;
    setContribFor({ ...contribFor, busy: true });
    try {
      await api.contributeGoal(contribFor.goal.id, signed);
      toast?.(
        `${contribFor.mode === "withdraw" ? "Withdrew" : "Added"} ${fmt(raw)} ${contribFor.mode === "withdraw" ? "from" : "to"} ${contribFor.goal.name}`,
        "success"
      );
      setContribFor(null);
      refreshGoals();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
      setContribFor({ ...contribFor, busy: false });
    }
  };

  const performDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await api.deleteGoal(toDelete.id);
      toast?.("Goal deleted", "success");
      setToDelete(null);
      refreshGoals();
    } catch (e) {
      toast?.("Failed: " + (e.message || ""), "error");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className={`${theme.surface} border ${theme.border} rounded-2xl p-4 flex flex-wrap gap-2`}>
        <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })}
          placeholder="Goal name" required
          className={`flex-1 min-w-40 px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`} />
        <input type="number" value={form.target} onChange={e => setForm({ ...form, target: e.target.value })}
          placeholder="Target" required
          className={`w-32 px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`} />
        {!form.account_id && (
          <input type="number" value={form.saved} onChange={e => setForm({ ...form, saved: e.target.value })}
            placeholder="Saved"
            className={`w-28 px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`} />
        )}
        <select value={form.account_id}
          onChange={e => setForm({ ...form, account_id: e.target.value })}
          title="Link to a bank account (optional). If set, progress auto-updates from the account balance."
          className={`min-w-44 px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`}>
          <option value="">Manual (no linked account)</option>
          {accounts.map(a => (
            <option key={a.id} value={a.id}>Linked · {a.name}</option>
          ))}
        </select>
        <motion.button whileTap={{ scale: 0.97 }} type="submit"
          className="bg-violet-500 hover:bg-violet-600 text-white px-4 py-2 rounded-xl text-sm font-semibold">Add</motion.button>
      </form>
      <div className="grid md:grid-cols-2 gap-4">
        {goals.map((g, i) => {
          const saved = Number(g.saved);
          const target = Number(g.target);
          const pct = Math.max(0, Math.min(100, (saved / target) * 100));
          const bg = GOAL_COLORS[i % GOAL_COLORS.length];
          const completed = saved >= target;
          const linked = g.accountId != null;
          return (
            <motion.div key={g.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
              className={`${theme.surface} border ${theme.border} rounded-2xl p-5 min-w-0 overflow-hidden`}>
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className={`w-10 h-10 rounded-xl ${bg} flex items-center justify-center flex-shrink-0`}>
                    <Target className="w-5 h-5 text-white" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-semibold truncate">{g.name}</div>
                    {linked && (
                      <div className={`text-[11px] ${theme.textSubtle} flex items-center gap-1 mt-0.5`}>
                        <Link2 className="w-3 h-3" />
                        <span className="truncate private-name" tabIndex={0}>{g.accountName || "Linked account"}</span>
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  {!linked && (
                    <motion.button whileTap={{ scale: 0.92 }}
                      onClick={() => setContribFor({ goal: g, amount: "", mode: "add" })}
                      disabled={completed}
                      title={completed ? "Goal already reached" : "Add money"}
                      className="bg-violet-500 hover:bg-violet-600 text-white text-xs font-semibold px-2.5 py-1.5 rounded-lg flex items-center gap-1 disabled:opacity-40">
                      <Plus className="w-3 h-3" /> Add
                    </motion.button>
                  )}
                  {!linked && (
                    <motion.button whileTap={{ scale: 0.92 }}
                      onClick={() => setContribFor({ goal: g, amount: "", mode: "withdraw" })}
                      disabled={saved <= 0}
                      title={saved <= 0 ? "Nothing to withdraw" : "Withdraw money"}
                      className={`text-xs font-semibold px-2.5 py-1.5 rounded-lg flex items-center gap-1 disabled:opacity-40 border ${theme.border} ${theme.hover}`}>
                      <TrendingDown className="w-3 h-3" /> Withdraw
                    </motion.button>
                  )}
                  <button onClick={() => setToDelete(g)} title="Delete goal">
                    <Trash2 className={`w-4 h-4 ${theme.textSubtle} hover:text-rose-500 transition-colors`} />
                  </button>
                </div>
              </div>
              <div className={`flex justify-between text-sm mb-2 ${theme.textMuted}`}>
                <span className="private-amount" tabIndex={0}>{fmt(saved)}</span>
                <span className="font-medium">{fmt(target)}</span>
              </div>
              <ProgressBar value={pct} color={bg} darkMode={darkMode} />
              <div className={`flex items-center justify-between mt-2`}>
                <span className={`text-xs ${theme.textSubtle}`}>
                  {Math.round(pct)}% complete
                  {!completed && saved < target && <span className="ml-1 private-amount" tabIndex={0}>· {fmt(target - saved)} to go</span>}
                </span>
                {g.deadline && (
                  <span className={`text-xs ${theme.textSubtle} flex items-center gap-1`}>
                    <Calendar className="w-3 h-3" /> {(parseLocalDate(g.deadline) ?? new Date(g.deadline)).toLocaleDateString()}
                  </span>
                )}
              </div>
            </motion.div>
          );
        })}
      </div>

      {/* Contribute / Withdraw sheet */}
      <Sheet open={!!contribFor} onClose={() => setContribFor(null)}
        title={contribFor?.mode === "withdraw"
          ? `Withdraw from ${contribFor?.goal?.name || ""}`
          : `Add to ${contribFor?.goal?.name || ""}`}
        theme={theme}>
        {contribFor && (
          <form onSubmit={contribute} className="space-y-4">
            <div className="text-center py-2">
              <div className={`text-xs ${theme.textSubtle}`}>Currently saved</div>
              <div className="text-2xl font-bold mt-1 private-amount" tabIndex={0}>{fmt(contribFor.goal.saved)}</div>
              <div className={`text-xs ${theme.textSubtle} mt-0.5`}>of {fmt(contribFor.goal.target)}</div>
            </div>
            {/* Mode toggle — flip between Add and Withdraw without closing
                the sheet. */}
            <div className={`flex p-1 rounded-xl ${darkMode ? "bg-slate-800" : "bg-slate-100"}`}>
              {["add", "withdraw"].map(m => (
                <button type="button" key={m}
                  onClick={() => setContribFor({ ...contribFor, mode: m })}
                  className={`flex-1 py-2 rounded-lg text-sm font-semibold capitalize transition ${
                    contribFor.mode === m
                      ? (darkMode ? "bg-slate-900 shadow text-violet-400" : "bg-white shadow text-violet-600")
                      : theme.textMuted
                  }`}>
                  {m}
                </button>
              ))}
            </div>
            <div>
              <label className={`text-[11px] font-semibold ${theme.textSubtle} uppercase tracking-wider block mb-1.5`}>
                {contribFor.mode === "withdraw" ? "Withdraw amount" : "Add amount"}
              </label>
              <input type="number" min="0.01" step="0.01" required autoFocus
                value={contribFor.amount}
                onChange={e => setContribFor({ ...contribFor, amount: e.target.value })}
                placeholder="0.00"
                className={`w-full px-3 py-2.5 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`} />
            </div>
            <div className="flex flex-wrap gap-2">
              {[25, 50, 100, 250, 500].map(amt => (
                <button type="button" key={amt}
                  onClick={() => setContribFor({ ...contribFor, amount: String(amt) })}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${theme.border} ${theme.hover}`}>
                  {contribFor.mode === "withdraw" ? "−" : "+"}{fmt(amt)}
                </button>
              ))}
            </div>
            <div className="flex gap-2 pt-2">
              <button type="button" onClick={() => setContribFor(null)}
                className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${theme.surface} border ${theme.border}`}>
                Cancel
              </button>
              <motion.button whileTap={{ scale: 0.97 }} type="submit" disabled={contribFor.busy}
                className={`flex-1 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60 ${
                  contribFor.mode === "withdraw"
                    ? "bg-rose-500 hover:bg-rose-600"
                    : "bg-violet-500 hover:bg-violet-600"
                }`}>
                {contribFor.busy
                  ? "Working…"
                  : contribFor.mode === "withdraw" ? "Withdraw" : "Add to goal"}
              </motion.button>
            </div>
          </form>
        )}
      </Sheet>

      <ConfirmDialog
        open={!!toDelete}
        onCancel={() => !deleting && setToDelete(null)}
        onConfirm={performDelete}
        theme={theme} darkMode={darkMode}
        busy={deleting}
        title="Delete this goal?"
        message={toDelete && `"${toDelete.name}" will be removed. ${toDelete.accountId ? "The linked bank account is unaffected." : "Your saved progress will be lost."}`}
        confirmLabel="Delete goal"
      />

      {/* Debts & loans section — sits under Goals per user spec. */}
      <div className="pt-4">
        <LoansSection theme={theme} darkMode={darkMode} toast={toast} />
      </div>
    </div>
  );
}

export { GoalsTab };
