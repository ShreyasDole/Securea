// CRM notes: what RMs recorded, which follow-ups are overdue, and a prompt-injection scan on every note.
// A note is data. Any sentence addressed to an AI is removed before the note leaves this module.
import { q } from "../db/client.js";
import { config } from "../config.js";
import { scanForInjection } from "./security.js";

export interface CrmNote {
  id: string;
  investorId: string;
  rmUserId: string;
  date: string;
  channel: string;
  summary: string;
  sentiment: string | null;
  followUpDue: string | null;
  followUpStatus: string | null;
  tags: string[];
  injectionFlag: boolean;
  /** What was removed, described, never quoted. */
  removed?: { count: number; rules: string[] };
  overdue: boolean;
  daysOverdue: number | null;
}

const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export function toNote(r: any, today = config.today): CrmNote {
  const scan = scanForInjection(r.summary ?? "");
  const due = r.follow_up_due ? String(r.follow_up_due).slice(0, 10) : null;
  const status = r.follow_up_status || null;
  const overdue = !!due && status !== "DONE" && due < today;
  return {
    id: r.interaction_id,
    investorId: r.investor_id,
    rmUserId: r.rm_user_id,
    date: String(r.interaction_date).slice(0, 10),
    channel: r.channel,
    summary: scan.cleaned,
    sentiment: r.sentiment || null,
    followUpDue: due,
    followUpStatus: status,
    tags: String(r.tags ?? "").split(";").filter(Boolean),
    injectionFlag: scan.flagged,
    removed: scan.flagged ? { count: scan.spans.length, rules: scan.rules } : undefined,
    overdue,
    daysOverdue: overdue ? days(due!, today) : null,
  };
}

export async function crmNotes(investorId: string, limit = 10): Promise<{ notes: CrmNote[]; total: number }> {
  const rows = await q<any>("SELECT * FROM crm_interactions WHERE investor_id = $1 ORDER BY interaction_date DESC, interaction_id DESC", [investorId]);
  const notes = rows.map((r) => toNote(r));
  return { notes: notes.slice(0, limit), total: notes.length };
}

/** Every note across the whole table, scanned. Used by the data-quality detector and the tests. */
export async function allCrmNotes(): Promise<CrmNote[]> {
  return (await q<any>("SELECT * FROM crm_interactions ORDER BY interaction_id")).map((r) => toNote(r));
}
