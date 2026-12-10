// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Notes feature - pinned-first sticky notes with per-note colour and
// optional date. Content encrypted at rest server-side.
//
// Public export: NotesTab (sole external consumer: Shell).

import React, { useState } from "react";
import { motion } from "framer-motion";
import { X, Pin } from "lucide-react";
import { useData } from "../context/DateContext.jsx";
import { api } from "../api/client.js";
import { parseLocalDate } from "../utils/format.js";

// ─── Notes Tab ────────────────────────────────────────────────────────────────
const NOTE_LIGHT = { amber:"bg-amber-50 border-amber-200", sky:"bg-sky-50 border-sky-200", emerald:"bg-emerald-50 border-emerald-200", violet:"bg-violet-50 border-violet-200", rose:"bg-rose-50 border-rose-200" };
const NOTE_DARK  = { amber:"bg-amber-500/10 border-amber-500/30", sky:"bg-sky-500/10 border-sky-500/30", emerald:"bg-emerald-500/10 border-emerald-500/30", violet:"bg-violet-500/10 border-violet-500/30", rose:"bg-rose-500/10 border-rose-500/30" };
const NOTE_DOT   = { amber:"bg-amber-400", sky:"bg-sky-400", emerald:"bg-emerald-400", violet:"bg-violet-400", rose:"bg-rose-400" };

function NotesTab({ theme, darkMode, toast }) {
  // Notes are isolated — no other data surface reads from them. The
  // narrow `refreshNotes` is sufficient for both create + delete; no
  // need to pay for the full 15-endpoint refreshAll fan-out.
  const { notes, refreshNotes } = useData();
  const [form, setForm] = useState({ title: "", content: "" });
  const submit = async (e) => {
    e.preventDefault();
    try {
      await api.createNote(form); setForm({ title: "", content: "" }); refreshNotes();
      toast?.("Note saved", "success");
    } catch { toast?.("Failed to save note", "error"); }
  };
  return (
    <div className="space-y-4">
      <form onSubmit={submit} className={`${theme.surface} border ${theme.border} rounded-2xl p-4 space-y-2`}>
        <input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })}
          placeholder="Title"
          className={`w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500`} />
        <textarea value={form.content} onChange={e => setForm({ ...form, content: e.target.value })}
          placeholder="Content" rows={3}
          className={`w-full px-3 py-2 ${theme.inputBg} border ${theme.border} rounded-xl text-sm focus:outline-none focus:border-violet-500 resize-none`} />
        <motion.button whileTap={{ scale: 0.97 }} type="submit"
          className="bg-violet-500 hover:bg-violet-600 text-white px-4 py-2 rounded-xl text-sm font-semibold">Save note</motion.button>
      </form>
      <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
        {notes.map(n => {
          const key = n.color || "amber";
          const bg = darkMode ? NOTE_DARK[key] || NOTE_DARK.amber : NOTE_LIGHT[key] || NOTE_LIGHT.amber;
          const dot = NOTE_DOT[key] || NOTE_DOT.amber;
          return (
            <motion.div key={n.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
              className={`rounded-2xl border p-4 ${bg}`}>
              <div className="flex items-start justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className={`w-3 h-3 rounded-full flex-shrink-0 ${dot}`} />
                  {n.pinned && <Pin className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />}
                </div>
                <button onClick={async () => { await api.deleteNote(n.id); refreshNotes(); toast?.("Note deleted"); }}>
                  <X className={`w-4 h-4 ${theme.textSubtle} hover:text-rose-500 transition-colors`} />
                </button>
              </div>
              {n.title && <div className="font-semibold text-sm mb-1">{n.title}</div>}
              <div className={`text-sm ${theme.textMuted} whitespace-pre-wrap line-clamp-4`}>{n.content}</div>
              {n.date && <div className={`text-xs ${theme.textSubtle} mt-2`}>{(parseLocalDate(n.date) ?? new Date(n.date)).toLocaleDateString()}</div>}
            </motion.div>
          );
        })}
      </div>
    </div>
  );
}

export { NotesTab };
