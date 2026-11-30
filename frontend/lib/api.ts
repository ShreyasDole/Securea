import type { Block, Source } from "./blocks";

export const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

export type AgentEvent =
  | { type: "step"; text: string }
  | { type: "block"; block: Block }
  | { type: "text"; delta: string }
  | { type: "sources"; sources: Source[] }
  | { type: "followups"; items: string[] }
  | { type: "error"; message: string }
  | { type: "done"; toolsUsed: string[]; engine: "gemini" | "offline" };

export interface ApiUser {
  user_id: string;
  full_name: string;
  role_id: string;
  role_name: string;
}

export interface Me {
  userId: string;
  name: string;
  role: string;
  roleName: string;
  capabilities: string[];
  pii: boolean;
  investors: { investor_id: string; investor_name: string; investor_classification: string; kyc_status: string }[];
}

export async function api<T>(path: string, userId: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { headers: { "x-user-id": userId }, cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

/** Downloads a file the API protects with the user header (a plain link cannot send it) and hands it to the browser. */
export async function downloadFile(path: string, userId: string, fallbackName: string): Promise<void> {
  const res = await fetch(`${API_URL}${path}`, { headers: { "x-user-id": userId }, cache: "no-store" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `Download failed (${res.status})`);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Streams a chat turn as server-sent events. Resolves when the stream ends. */
export async function streamChat(
  args: { userId: string; message: string; investorId?: string; documentIds?: string[]; history?: { role: "user" | "assistant"; text: string }[] },
  onEvent: (e: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_URL}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user-id": args.userId },
    body: JSON.stringify({ message: args.message, investorId: args.investorId, history: args.history, documentIds: args.documentIds }),
    signal,
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `Chat failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const line = chunk.split("\n").find((l) => l.startsWith("data: "));
      if (line) {
        try {
          onEvent(JSON.parse(line.slice(6)));
        } catch {
          /* ignore malformed frame */
        }
      }
    }
  }
}
