// Input validation shared by the routes: bad input is the caller's mistake, so it is a 400 with a plain message, never a 500.
// The server's error handler turns any error carrying a statusCode below 500 into that status.
export class BadInput extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "BadInput";
  }
}

/** A whole number from a query string, path segment or body field. Missing or empty gives the default; anything else must be a whole number in range. */
export function intParam(raw: unknown, name: string, o: { def: number; min?: number; max?: number }): number {
  if (raw == null || raw === "") return o.def;
  const text = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
  if (!/^-?\d+$/.test(text)) throw new BadInput(`${name} must be a whole number.`);
  const n = Number(text);
  if (!Number.isSafeInteger(n)) throw new BadInput(`${name} is out of range.`);
  const { min = 0, max = Number.MAX_SAFE_INTEGER } = o;
  if (n < min || n > max) throw new BadInput(`${name} must be between ${min} and ${max}.`);
  return n;
}

/** A plain string of reasonable length (query or body). Missing gives undefined; arrays and objects are refused. */
export function textParam(raw: unknown, name: string, maxLen = 200): string | undefined {
  if (raw == null || raw === "") return undefined;
  if (typeof raw !== "string") throw new BadInput(`${name} must be text.`);
  if (raw.length > maxLen) throw new BadInput(`${name} is too long (at most ${maxLen} characters).`);
  return raw;
}
