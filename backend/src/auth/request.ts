// Resolves the Principal for an HTTP request. Every route uses principalOf(req).
// AUTH_MODE=jwt: a Bearer token (POST /api/auth/login) is required.
// AUTH_MODE=demo (default outside production): a Bearer token, or the x-user-id header for scripted demos.
// File links carry a short-lived signed download token (?dl=, from GET /api/auth/download-token) bound to one path.
// There is no fallback identity: a request that names nobody is rejected with 401.
import { q } from "../db/client.js";
import { AccessDenied, loadPrincipal, type Principal } from "./principal.js";
import { authMode, Unauthenticated, verifyToken } from "./jwt.js";

export const CLIENT_ROLE = "CLIENT";

/** A client login sees exactly one investor: their own. Read-only portfolio access, no PII of anyone else. */
export async function loadClientPrincipal(userId: string): Promise<Principal> {
  const [c] = await q<{ user_id: string; investor_id: string; investor_name: string | null }>(
    `SELECT c.user_id, c.investor_id, i.investor_name FROM app.client_logins c
     LEFT JOIN investor_master i ON i.investor_id = c.investor_id WHERE c.user_id = $1`,
    [userId],
  );
  if (!c) throw new Unauthenticated(`Unknown client login ${userId}.`);
  return {
    userId: c.user_id,
    name: c.investor_name ?? c.investor_id,
    role: CLIENT_ROLE,
    roleName: "Client",
    caps: new Set(["VIEW_PORTFOLIO_DATA"]),
    grants: [{ scope_type: "INVESTOR", scope_id: c.investor_id, access_level: "READ", pii_visible: "N" }],
    pii: false,
  };
}

/** Loads staff or client principal for a token subject. */
export async function principalFor(userId: string, role?: string): Promise<Principal> {
  if (role === CLIENT_ROLE) return loadClientPrincipal(userId);
  try {
    return await loadPrincipal(userId);
  } catch (e) {
    if (e instanceof AccessDenied) throw new Unauthenticated(e.message);
    throw e;
  }
}

/** Paths a download token may be minted for or honoured on: file routes only. */
export function isFilePath(path: string): boolean {
  return /^\/api\/documents\/[A-Za-z0-9_.-]+\/file$/.test(path) || /^\/api\/reports\/[A-Za-z0-9_.-]+\.(pdf|xlsx|csv)$/.test(path);
}

/** CLIENT logins reach only the portal: identity, product shelf, and wallet/SIPs/goals of their own investor, plus chat/history. */
export function clientPathAllowed(path: string): boolean {
  return (
    path === "/health" || path === "/api/me" || path.startsWith("/api/auth/") || path === "/api/products" ||
    /^\/api\/clients\/[^/]+\/(wallet|sips|goals)$/.test(path) || path === "/api/chat" ||
    path === "/api/conversations" || path.startsWith("/api/conversations/") || path === "/api/memories"
  );
}

/** Staff-only guard: client logins get 403. Call after principalOf on every non-portal route. */
export function requireStaff(p: Principal) {
  if (p.role === CLIENT_ROLE) throw new AccessDenied("Client logins cannot use this endpoint.");
}

function pathOf(url: string): string {
  return (url || "").split("?")[0];
}

export async function principalOf(req: any): Promise<Principal> {
  const auth = String(req.headers?.authorization ?? "");
  if (/^Bearer\s+/i.test(auth)) {
    const claims = verifyToken(auth.replace(/^Bearer\s+/i, "").trim());
    if (claims.typ && claims.typ !== "session") throw new Unauthenticated("This token cannot be used as a session token.");
    return principalFor(claims.sub, claims.role);
  }
  const dl = req.query?.dl;
  if (typeof dl === "string" && dl) {
    const claims = verifyToken(dl);
    const dlPath = pathOf(req.url);
    if (String(req.method).toUpperCase() !== "GET" || !isFilePath(dlPath)) throw new Unauthenticated("Download links work only for file downloads.");
    if (claims.typ !== "download" || claims.path !== dlPath) throw new Unauthenticated("Download link is not valid for this file.");
    return principalFor(claims.sub, claims.role);
  }
  const header = req.headers?.["x-user-id"];
  if (typeof header === "string" && header) {
    if (authMode() !== "demo") throw new Unauthenticated("Sign in required: send Authorization: Bearer <token>.");
    return principalFor(header);
  }
  throw new Unauthenticated("Sign in required.");
}
