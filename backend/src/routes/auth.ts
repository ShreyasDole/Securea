// auth routes (owner: Yash). PF-04: sign in with a password, who am I, sign out, signed download links.
import type { FastifyInstance } from "fastify";
import { q } from "../db/client.js";
import { CLIENT_ROLE, isFilePath, principalFor, principalOf } from "../auth/request.js";
import { DOWNLOAD_TTL_SECONDS, hashPassword, signToken, Unauthenticated, verifyPassword } from "../auth/jwt.js";
import { recordAudit } from "../audit/index.js";
import { accessibleInvestors } from "../auth/principal.js";

export const MAX_FAILED = 5;
export const LOCK_MINUTES = 15;

const badRequest = (m: string) => Object.assign(new Error(m), { statusCode: 400 });

/** Resolves a login name (user id or email) to a staff user or a client login. */
async function resolveLogin(login: string): Promise<{ userId: string; role?: string } | null> {
  const [staff] = await q<{ user_id: string }>(
    "SELECT user_id FROM users u WHERE status = 'ACTIVE' AND (lower(user_id) = lower($1) OR lower(to_jsonb(u)->>'email') = lower($1)) LIMIT 1",
    [login],
  );
  if (staff) return { userId: staff.user_id };
  const [client] = await q<{ user_id: string }>("SELECT user_id FROM app.client_logins WHERE lower(user_id) = lower($1) OR lower(email) = lower($1) LIMIT 1", [login]);
  if (client) return { userId: client.user_id, role: CLIENT_ROLE };
  return null;
}

async function audit(userId: string, role: string, outcome: "ALLOWED" | "DENIED", reason: string) {
  try {
    await recordAudit({ userId, role }, { action: "LOGIN", entityType: "USER", entityId: userId, outcome, reason });
  } catch {
    /* audit must never block sign-in */
  }
}

const DUMMY_HASH = hashPassword("not-a-real-password");
const attempts = new Map<string, number[]>();
/** In-memory sliding window: 20 sign-in attempts per IP per 10 minutes. */
function ipAllowed(ip: string): boolean {
  const now = Date.now();
  const recent = (attempts.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
  recent.push(now);
  attempts.set(ip, recent);
  if (attempts.size > 5000) for (const [k, v] of attempts) if (!v.some((t) => now - t < 10 * 60_000)) attempts.delete(k);
  return recent.length <= 20;
}

export async function register(app: FastifyInstance) {
  app.post("/api/auth/login", async (req, reply) => {
    const body = (req.body ?? {}) as { email?: unknown; userId?: unknown; password?: unknown };
    const login = typeof body.userId === "string" && body.userId.trim() ? body.userId.trim() : typeof body.email === "string" ? body.email.trim() : "";
    if (!login || login.length > 200) throw badRequest("email or userId is required");
    if (typeof body.password !== "string" || !body.password || body.password.length > 200) throw badRequest("password is required");

    if (!ipAllowed(String(req.ip))) return reply.code(429).send({ error: "Too many sign-in attempts. Try again later." });
    const who = await resolveLogin(login);
    const generic = () => reply.code(401).send({ error: "Invalid credentials." });
    if (!who) {
      verifyPassword(body.password, DUMMY_HASH); // equalise timing with the known-user path
      return generic();
    }
    const [cred] = await q<{ password_hash: string; failed_attempts: number; locked_until: string | null }>(
      "SELECT password_hash, failed_attempts, locked_until FROM app.user_credentials WHERE user_id = $1",
      [who.userId],
    );
    if (!cred) {
      verifyPassword(body.password, DUMMY_HASH);
      return generic();
    }
    if (cred.locked_until && new Date(cred.locked_until).getTime() <= Date.now()) {
      await q("UPDATE app.user_credentials SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1", [who.userId]);
      cred.failed_attempts = 0;
    }
    if (cred.locked_until && new Date(cred.locked_until).getTime() > Date.now()) {
      await audit(who.userId, who.role ?? "", "DENIED", "account locked");
      return reply.code(423).send({ error: `Account locked after ${MAX_FAILED} failed attempts. Try again after ${new Date(cred.locked_until).toISOString()}.` });
    }
    if (!verifyPassword(body.password, cred.password_hash)) {
      await q(
        `UPDATE app.user_credentials SET failed_attempts = failed_attempts + 1,
           locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
         WHERE user_id = $1`,
        [who.userId, MAX_FAILED, LOCK_MINUTES],
      );
      await audit(who.userId, who.role ?? "", "DENIED", "bad password");
      return generic();
    }
    await q("UPDATE app.user_credentials SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE user_id = $1", [who.userId]);
    const p = await principalFor(who.userId, who.role);
    const token = signToken({ sub: p.userId, role: p.role, typ: "session" });
    await audit(p.userId, p.role, "ALLOWED", "signed in");
    return { token, user: { userId: p.userId, name: p.name, role: p.role, roleName: p.roleName, capabilities: [...p.caps], pii: p.pii } };
  });

  // Tokens are stateless; logout is recorded and the client drops its token.
  app.post("/api/auth/logout", async (req) => {
    const p = await principalOf(req);
    await audit(p.userId, p.role, "ALLOWED", "signed out");
    return { ok: true };
  });

  app.get("/api/auth/me", async (req) => {
    const p = await principalOf(req);
    return { userId: p.userId, name: p.name, role: p.role, roleName: p.roleName, capabilities: [...p.caps], pii: p.pii, investors: await accessibleInvestors(p) };
  });

  // GET /api/auth/download-token?path=/api/documents/DOC-1/file -> a 5-minute token valid only for that path.
  app.get("/api/auth/download-token", async (req) => {
    const p = await principalOf(req);
    const path = (req.query as any)?.path;
    if (typeof path !== "string" || !/^\/api\/[A-Za-z0-9_\-./%]+$/.test(path) || path.includes("..") || !isFilePath(path)) throw badRequest("download tokens are only issued for file routes");
    if (!p.userId) throw new Unauthenticated("Sign in required.");
    return { token: signToken({ sub: p.userId, role: p.role, typ: "download", path }, DOWNLOAD_TTL_SECONDS), expiresIn: DOWNLOAD_TTL_SECONDS };
  });
}
