// Calendar helpers for point-in-time panels (ME-01, ME-03). All dates are ISO yyyy-mm-dd strings in UTC.

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function parse(iso: string): Date {
  if (!ISO.test(iso)) throw new Error(`Expected an ISO date (yyyy-mm-dd), got "${iso}"`);
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date "${iso}"`);
  return d;
}

const fmt = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(iso: string, days: number): string {
  const d = parse(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return fmt(d);
}

export function addMonths(iso: string, months: number): string {
  const d = parse(iso);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return fmt(target);
}

/** Whole days from a to b (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((parse(b).getTime() - parse(a).getTime()) / 86_400_000);
}

/** Last calendar day of the month containing iso. */
export function monthEnd(iso: string): string {
  const d = parse(iso);
  return fmt(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
}

/** Every calendar month-end m with from <= m <= to, ascending. Empty when from > to. */
export function monthEnds(from: string, to: string): string[] {
  const start = parse(from);
  const end = parse(to);
  const out: string[] = [];
  let y = start.getUTCFullYear();
  let m = start.getUTCMonth();
  for (;;) {
    const me = new Date(Date.UTC(y, m + 1, 0));
    if (me > end) break;
    if (me >= start) out.push(fmt(me));
    m += 1;
    if (m === 12) { m = 0; y += 1; }
  }
  return out;
}

export interface TimeSplit<T> { train: T[]; test: T[]; cutoff: string }

/**
 * Out-of-time split (ME-03): the earliest trainFrac of the distinct as-of dates train, the later dates test.
 * cutoff is the last training as-of date; every test row has asOf > cutoff, so no future row ever trains the model.
 * With a single as-of date everything trains and test is empty.
 */
export function timeSplit<T extends { asOf: string }>(rows: T[], trainFrac = 0.7): TimeSplit<T> {
  if (!(trainFrac > 0 && trainFrac <= 1)) throw new Error(`trainFrac must be in (0, 1], got ${trainFrac}`);
  const dates = [...new Set(rows.map((r) => r.asOf))].sort();
  if (!dates.length) return { train: [], test: [], cutoff: "" };
  const nTrain = dates.length === 1 ? 1 : Math.max(1, Math.min(dates.length - 1, Math.round(dates.length * trainFrac)));
  const cutoff = dates[nTrain - 1];
  return { train: rows.filter((r) => r.asOf <= cutoff), test: rows.filter((r) => r.asOf > cutoff), cutoff };
}
