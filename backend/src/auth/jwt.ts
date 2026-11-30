// Password hashing (scrypt, per-user salt) and HS256 JSON Web Tokens, using node:crypto only.
import crypto from "node:crypto";

export const TOKEN_TTL_SECONDS = 8 * 60 * 60; // 8 hours
export const DOWNLOAD_TTL_SECONDS = 5 * 60; // file links live for 5 minutes

/** "jwt" requires a Bearer token; "demo" (default outside production) also accepts the x-user-id header. */
export function authMode(): "jwt" | "demo" {
  const m = (process.env.AUTH_MODE ?? "").toLowerCase();
  if (m === "jwt" || m === "demo") return m;
  return process.env.NODE_ENV === "production" ? "jwt" : "demo";
}

let demoSecret: string | null = null;
function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (s && s.length >= (authMode() === "jwt" ? 32 : 16)) return s;
  if (authMode() === "jwt") throw Object.assign(new Error("AUTH_SECRET (32+ characters) is required when AUTH_MODE=jwt."), { statusCode: 500 });
  if (!demoSecret) {
    demoSecret = crypto.randomBytes(32).toString("hex");
    console.warn("[auth] AUTH_SECRET not set: using a random per-process secret (demo mode). Tokens end when the server restarts.");
  }
  return demoSecret;
}

/** Boot-time guard: jwt mode must not start without a strong secret. */
export function secretCheck() {
  secret();
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signToken(claims: Record<string, unknown>, ttlSeconds = TOKEN_TTL_SECONDS): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64u(JSON.stringify({ ...claims, iat: now, exp: now + ttlSeconds }));
  const sig = crypto.createHmac("sha256", secret()).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

export class Unauthenticated extends Error {
  statusCode = 401;
  constructor(message: string) {
    super(message);
    this.name = "Unauthenticated";
  }
}

/** Verifies signature, algorithm and expiry. Throws Unauthenticated (401) on any problem. */
export function verifyToken(token: string): Record<string, any> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Unauthenticated("Malformed token.");
  const [head, body, sig] = parts;
  let header: any;
  let claims: any;
  try {
    header = JSON.parse(Buffer.from(head, "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw new Unauthenticated("Malformed token.");
  }
  if (header?.alg !== "HS256") throw new Unauthenticated("Unsupported token algorithm.");
  const expect = crypto.createHmac("sha256", secret()).update(`${head}.${body}`).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) throw new Unauthenticated("Invalid token signature.");
  if (typeof claims?.exp !== "number" || claims.exp <= Math.floor(Date.now() / 1000)) throw new Unauthenticated("Token expired. Please sign in again.");
  if (typeof claims?.sub !== "string" || !claims.sub) throw new Unauthenticated("Token has no subject.");
  return claims;
}

/** scrypt$N$r$p$salt$hash, all base64url. */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${b64u(salt)}$${b64u(hash)}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expect = Buffer.from(hash, "base64url");
  const got = crypto.scryptSync(password, Buffer.from(salt, "base64url"), expect.length, { N: Number(n), r: Number(r), p: Number(p) });
  return got.length === expect.length && crypto.timingSafeEqual(got, expect);
}
