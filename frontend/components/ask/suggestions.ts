// The four starter prompts on the empty Ask screen, by role (text lives in role-prompts.json so a backend test can run each one).
import { BarChart3, Database, FileText, Lightbulb, ListChecks, Scale, ScanSearch, ShieldCheck, Upload, type LucideIcon } from "lucide-react";
import prompts from "./role-prompts.json";

export interface Suggestion { label: string; icon: LucideIcon; tint: string }

const ICONS: Record<string, LucideIcon> = { BarChart3, Database, FileText, Lightbulb, ListChecks, Scale, ScanSearch, ShieldCheck, Upload };
const TINTS: Record<string, string> = {
  blue: "from-sky-400 to-brand-500",
  violet: "from-violet-400 to-violet-600",
  green: "from-emerald-400 to-emerald-600",
  orange: "from-orange-400 to-orange-600",
};

type Entry = { lead: string; items: { label: string; icon: string; tint: string }[] };
const table = prompts as unknown as Record<string, Entry | string>;
const shape = (e: Entry) => ({ lead: e.lead, items: e.items.map((i): Suggestion => ({ label: i.label, icon: ICONS[i.icon] ?? Lightbulb, tint: TINTS[i.tint] ?? TINTS.blue })) });

export const suggestionsFor = (role?: string | null) => {
  const e = role ? table[role] : undefined;
  return shape(typeof e === "object" ? e : (table.FALLBACK as Entry));
};
