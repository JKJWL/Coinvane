// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Category icon + color maps extracted from App.jsx. Keyed by the
// category name as it lives in the `categories` table (and as every
// sync path normalizes to). An unknown category falls back to
// `Briefcase` / "#6b7280" at the call sites via `|| Briefcase`.
//
// The value of CAT_ICONS is a Lucide React component reference — NOT
// a string — so this file imports from lucide-react directly.

import {
  Utensils, Coffee, Car, Film, ShoppingBag, Zap, Repeat, Heart,
  DollarSign, Plane, Home, GraduationCap, Gift, Music, Book, Briefcase,
} from "lucide-react";

export const CAT_ICONS = {
  "Groceries": Utensils, "Restaurants": Coffee, "Gas & Fuel": Car,
  "Entertainment": Film, "Shopping": ShoppingBag, "Utilities": Zap,
  "Subscriptions": Repeat, "Health & Fitness": Heart, "Income": DollarSign,
  "Travel": Plane, "Home": Home, "Education": GraduationCap,
  "Gifts": Gift, "Music": Music, "Books": Book, "Other": Briefcase,
};

export const CAT_COLORS = {
  "Groceries": "#10b981", "Restaurants": "#f59e0b", "Gas & Fuel": "#ef4444",
  "Entertainment": "#ec4899", "Shopping": "#8b5cf6", "Utilities": "#3b82f6",
  "Subscriptions": "#06b6d4", "Health & Fitness": "#f43f5e", "Income": "#10b981",
  "Travel": "#0ea5e9", "Home": "#a855f7", "Education": "#eab308",
  "Gifts": "#ec4899", "Other": "#6b7280",
};
