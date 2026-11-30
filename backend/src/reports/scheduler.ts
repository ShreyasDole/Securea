// Scheduled reports: a once-a-minute in-process tick that runs every schedule whose cron matches the current minute,
// generates the report as the schedule's owner (so their scope applies) and writes an activity row.
import { recordActivity } from "../audit/index.js";
import { loadPrincipal } from "../auth/principal.js";
import { isReportType } from "./build.js";
import { generateReport } from "./service.js";
import { listSchedules, markScheduleRun, type Schedule } from "./store.js";

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day of week", min: 0, max: 6 },
];

function expand(part: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const piece of part.split(",")) {
    const m = piece.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) return null;
    let lo = min;
    let hi = max;
    if (m[1] !== "*") {
      const [a, b] = m[1].split("-").map(Number);
      lo = a;
      hi = b ?? (m[2] ? max : a);
    }
    if (lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** Five-field cron (minute hour day-of-month month day-of-week; * , - / supported). Returns null when invalid. */
export function parseCron(expr: string): Set<number>[] | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets = parts.map((p, i) => expand(p, FIELDS[i].min, FIELDS[i].max));
  return sets.every(Boolean) ? (sets as Set<number>[]) : null;
}

export function cronMatches(expr: string, d: Date): boolean {
  const s = parseCron(expr);
  if (!s) return false;
  const dom = expr.trim().split(/\s+/)[2] === "*";
  const dow = expr.trim().split(/\s+/)[4] === "*";
  const dayOk = dom || dow ? s[2].has(d.getUTCDate()) && s[4].has(d.getUTCDay()) : s[2].has(d.getUTCDate()) || s[4].has(d.getUTCDay());
  return s[0].has(d.getUTCMinutes()) && s[1].has(d.getUTCHours()) && s[3].has(d.getUTCMonth() + 1) && dayOk;
}

const minuteKey = (d: Date) => Math.floor(d.getTime() / 60_000);

export async function runSchedule(s: Schedule, at = new Date()): Promise<{ reportId: string | null; error: string | null }> {
  try {
    if (!isReportType(s.type)) throw new Error(`Unknown report type ${s.type}.`);
    const principal = await loadPrincipal(s.ownerId);
    const r = await generateReport({ type: s.type, scope: s.scope, period: s.period }, { principal, defaultInvestorId: s.scope?.kind === "investor" ? s.scope.id : undefined });
    await markScheduleRun(s.id, r.id, null, at);
    await recordActivity({ actorType: "SYSTEM", activityType: "SCHEDULED_REPORT", entityType: "REPORT", entityId: r.id, summary: `Scheduled ${s.type.replace(/_/g, " ").toLowerCase()} for ${r.scopeLabel} generated (${s.id}, ${s.cron})` });
    return { reportId: r.id, error: null };
  } catch (e: any) {
    await markScheduleRun(s.id, null, e.message, at);
    await recordActivity({ actorType: "SYSTEM", activityType: "SCHEDULED_REPORT_FAILED", entityType: "REPORT_SCHEDULE", entityId: s.id, summary: `Scheduled report ${s.id} failed: ${e.message}` });
    return { reportId: null, error: e.message };
  }
}

/** Runs every active schedule due at `now` that has not already run in this minute. */
export async function runDueSchedules(now = new Date()): Promise<{ id: string; reportId: string | null; error: string | null }[]> {
  const out = [];
  for (const s of await listSchedules()) {
    if (!cronMatches(s.cron, now)) continue;
    if (s.lastRun && minuteKey(new Date(s.lastRun)) === minuteKey(now)) continue;
    out.push({ id: s.id, ...(await runSchedule(s, now)) });
  }
  return out;
}

let timer: NodeJS.Timeout | null = null;
let busy = false;

export function startScheduler(log: (s: string) => void = () => {}) {
  if (timer || process.env.REPORT_SCHEDULER === "off") return;
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const ran = await runDueSchedules();
      if (ran.length) log(`scheduled reports: ${ran.map((r) => `${r.id}${r.error ? " failed" : " ok"}`).join(", ")}`);
    } catch (e: any) {
      log(`scheduler error: ${e.message}`);
    } finally {
      busy = false;
    }
  }, 60_000);
  timer.unref();
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
