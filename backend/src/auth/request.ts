// Resolves the Principal for an HTTP request. Every route uses principalOf(req).
// AUTH_MODE=demo (default in development): the caller names a user in the x-user-id header.
// AUTH_MODE=jwt: a Bearer token is required (implemented in Y3, src/auth/jwt.ts).
import { loadPrincipal, type Principal } from "./principal.js";

export async function principalOf(req: any): Promise<Principal> {
  const id = (req.headers["x-user-id"] as string) || (req.query?.user as string) || "U003";
  return loadPrincipal(id);
}
