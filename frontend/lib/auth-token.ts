// Session token from POST /api/auth/login, kept in localStorage and sent as Authorization: Bearer on every request.
import { API_URL } from "./api";

const TOKEN_KEY = "securea.token";

export function getToken(): string | null {
  try {
    return typeof window === "undefined" ? null : localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(t: string | null) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Headers that identify the caller. Only the signed token: no user id is ever trusted from the browser. */
export function authHeaders(): Record<string, string> {
  const t = getToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
}

/** On 401 the session is over: drop the token and go to /login. */
export function handleUnauthorized(status: number) {
  if (status !== 401 || typeof window === "undefined") return;
  setToken(null);
  try {
    localStorage.removeItem("securea.user");
  } catch {
    /* ignore */
  }
  if (window.location.pathname !== "/login") window.location.href = "/login";
}

/** Real sign-in. Returns the user id on success, throws with the server's message otherwise. */
export async function login(login: string, password: string): Promise<string> {
  const res = await fetch(`${API_URL}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(/@/.test(login) ? { email: login, password } : { userId: login, password }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Sign-in failed (${res.status})`);
  setToken(body.token);
  return body.user.userId as string;
}

export async function logout() {
  const headers = authHeaders();
  setToken(null);
  if (headers.Authorization) await fetch(`${API_URL}/api/auth/logout`, { method: "POST", headers }).catch(() => {});
}

/** A 5-minute signed link for a file download (replaces ?user= in URLs). */
export async function downloadUrl(path: string): Promise<string> {
  const res = await fetch(`${API_URL}/api/auth/download-token?path=${encodeURIComponent(path)}`, { headers: authHeaders() });
  handleUnauthorized(res.status);
  if (!res.ok) throw new Error(`Could not create a download link (${res.status})`);
  const { token } = await res.json();
  return `${API_URL}${path}?dl=${encodeURIComponent(token)}`;
}
