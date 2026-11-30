// PF-06: conversation persistence. Every read and write is filtered by the owner's user_id, so one user can never
// see, change or delete another user's conversations. Callers pass the Principal's userId.
import crypto from "node:crypto";
import { q } from "../db/client.js";
import { generateOnce } from "../llm/gemini.js";

export class BadRequest extends Error {
  statusCode = 400;
}
export class NotFound extends Error {
  statusCode = 404;
}

export interface ConversationRow {
  id: string;
  user_id: string;
  title: string;
  investor_id: string | null;
  created_at: string;
  updated_at: string;
  archived: boolean;
}

export interface MessageRow {
  id: number;
  conversation_id: string;
  role: "user" | "assistant";
  text: string;
  blocks: unknown[];
  sources: unknown[];
  tools_used: string[];
  engine: string | null;
  feedback: number | null;
  feedback_note: string | null;
  created_at: string;
}

/** Turns kept as model context (one turn = one message). */
export const HISTORY_TURNS = 12;

export async function createConversation(userId: string, investorId?: string | null, title = "New conversation"): Promise<ConversationRow> {
  const id = `CONV-${crypto.randomUUID()}`;
  const [row] = await q<ConversationRow>(
    "INSERT INTO app.conversations (id, user_id, title, investor_id) VALUES ($1, $2, $3, $4) RETURNING *",
    [id, userId, title.slice(0, 200), investorId ?? null],
  );
  return row;
}

/** The conversation if it belongs to userId, else NotFound (never reveals whether someone else's id exists). */
export async function getOwned(userId: string, id: string): Promise<ConversationRow> {
  if (typeof id !== "string" || !id || id.length > 80) throw new BadRequest("Invalid conversation id.");
  const [row] = await q<ConversationRow>("SELECT * FROM app.conversations WHERE id = $1 AND user_id = $2", [id, userId]);
  if (!row) throw new NotFound(`Conversation ${id} not found.`);
  return row;
}

export interface ListOpts {
  q?: string;
  limit?: number;
  before?: string;
  includeArchived?: boolean;
}

/** Own conversations, newest first. `q` searches titles and message text (full-text, with a substring fallback). */
export async function listConversations(userId: string, opts: ListOpts = {}) {
  const limit = opts.limit == null ? 30 : Number(opts.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new BadRequest("limit must be an integer from 1 to 100.");
  let before: string | null = null;
  if (opts.before) {
    if (Number.isNaN(Date.parse(opts.before))) throw new BadRequest("before must be an ISO timestamp.");
    before = new Date(opts.before).toISOString();
  }
  const term = (opts.q ?? "").trim().slice(0, 200);
  const params: unknown[] = [userId, limit, before, !!opts.includeArchived];
  let search = "";
  if (term) {
    params.push(term, `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    search = `AND (to_tsvector('english', c.title) @@ plainto_tsquery('english', $5) OR c.title ILIKE $6
      OR EXISTS (SELECT 1 FROM app.messages m WHERE m.conversation_id = c.id
                 AND (to_tsvector('english', m.text) @@ plainto_tsquery('english', $5) OR m.text ILIKE $6)))`;
  }
  return q<ConversationRow & { message_count: number }>(
    `SELECT c.*, (SELECT COUNT(*) FROM app.messages m WHERE m.conversation_id = c.id) AS message_count
     FROM app.conversations c
     WHERE c.user_id = $1 AND ($3::timestamptz IS NULL OR c.updated_at < $3) AND ($4 OR NOT c.archived) ${search}
     ORDER BY c.updated_at DESC LIMIT $2`,
    params,
  );
}

export async function getConversation(userId: string, id: string) {
  const conversation = await getOwned(userId, id);
  const messages = await q<MessageRow>("SELECT * FROM app.messages WHERE conversation_id = $1 ORDER BY id", [id]);
  return { conversation, messages };
}

export async function updateConversation(userId: string, id: string, patch: { title?: unknown; archived?: unknown }) {
  await getOwned(userId, id);
  if (patch.title !== undefined && (typeof patch.title !== "string" || !patch.title.trim())) throw new BadRequest("title must be a non-empty string.");
  if (patch.archived !== undefined && typeof patch.archived !== "boolean") throw new BadRequest("archived must be a boolean.");
  const [row] = await q<ConversationRow>(
    `UPDATE app.conversations SET title = COALESCE($3, title), archived = COALESCE($4, archived), updated_at = now()
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [id, userId, typeof patch.title === "string" ? patch.title.trim().slice(0, 200) : null, typeof patch.archived === "boolean" ? patch.archived : null],
  );
  return row;
}

export async function deleteConversation(userId: string, id: string) {
  await getOwned(userId, id);
  await q("DELETE FROM app.conversations WHERE id = $1 AND user_id = $2", [id, userId]);
  return { deleted: id };
}

export interface NewMessage {
  role: "user" | "assistant";
  text: string;
  blocks?: unknown[];
  sources?: unknown[];
  toolsUsed?: string[];
  engine?: string | null;
}

export async function addMessage(conversationId: string, m: NewMessage): Promise<MessageRow> {
  const [row] = await q<MessageRow>(
    `INSERT INTO app.messages (conversation_id, role, text, blocks, sources, tools_used, engine)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::text[], $7) RETURNING *`,
    [conversationId, m.role, m.text ?? "", JSON.stringify(m.blocks ?? []), JSON.stringify(m.sources ?? []), m.toolsUsed ?? [], m.engine ?? null],
  );
  await q("UPDATE app.conversations SET updated_at = now() WHERE id = $1", [conversationId]);
  return row;
}

/** The last HISTORY_TURNS messages of an owned conversation, oldest first, as model context. */
export async function loadHistory(userId: string, conversationId: string, turns = HISTORY_TURNS) {
  await getOwned(userId, conversationId);
  const rows = await q<{ role: "user" | "assistant"; text: string }>(
    "SELECT role, text FROM (SELECT id, role, text FROM app.messages WHERE conversation_id = $1 AND text <> '' ORDER BY id DESC LIMIT $2) t ORDER BY id",
    [conversationId, turns],
  );
  return rows;
}

/** Fallback title: the first six words of the opening question. */
export function fallbackTitle(message: string): string {
  const words = message.replace(/\s+/g, " ").trim().split(" ").slice(0, 6).join(" ");
  return (words || "New conversation").slice(0, 80);
}

/** A short title from Gemini when the budget allows (generateOnce checks llmAllowed), else the first six words. */
export async function autoTitle(message: string): Promise<string> {
  const t = await generateOnce({
    purpose: "conversation_title",
    prompt: `Write a title of at most 6 words for a conversation that starts with this question. Reply with the title only, no quotes.\n\n${message.slice(0, 500)}`,
    maxOutputTokens: 24,
    temperature: 0,
  });
  const clean = t?.replace(/["'\n\r*#]/g, " ").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, 80) : fallbackTitle(message);
}

export async function setFeedback(userId: string, conversationId: string, messageId: string | number, value: unknown, note?: unknown) {
  await getOwned(userId, conversationId);
  if (value !== 1 && value !== -1 && value !== null) throw new BadRequest("value must be 1, -1 or null.");
  if (note !== undefined && note !== null && typeof note !== "string") throw new BadRequest("note must be a string.");
  const mid = Number(messageId);
  if (!Number.isInteger(mid)) throw new BadRequest("Invalid message id.");
  const [row] = await q<MessageRow>(
    "UPDATE app.messages SET feedback = $3, feedback_note = $4 WHERE id = $1 AND conversation_id = $2 AND role = 'assistant' RETURNING id, feedback, feedback_note",
    [mid, conversationId, value, typeof note === "string" ? note.slice(0, 1000) : null],
  );
  if (!row) throw new NotFound(`Assistant message ${mid} not found in ${conversationId}.`);
  return row;
}

/** Saves a fact the user chose to remember. It is approved immediately because the user asked for it explicitly. */
export async function remember(userId: string, conversationId: string, messageId: string | number, fact?: unknown) {
  const conv = await getOwned(userId, conversationId);
  const mid = Number(messageId);
  if (!Number.isInteger(mid)) throw new BadRequest("Invalid message id.");
  const [msg] = await q<{ text: string }>("SELECT text FROM app.messages WHERE id = $1 AND conversation_id = $2", [mid, conversationId]);
  if (!msg) throw new NotFound(`Message ${mid} not found in ${conversationId}.`);
  if (fact !== undefined && (typeof fact !== "string" || !fact.trim())) throw new BadRequest("fact must be a non-empty string.");
  const text = (typeof fact === "string" ? fact : msg.text).trim().slice(0, 1000);
  if (!text) throw new BadRequest("Nothing to remember: the message is empty.");
  const [row] = await q("INSERT INTO app.memories (user_id, investor_id, fact, source_message_id, approved) VALUES ($1, $2, $3, $4, true) RETURNING *", [
    userId,
    conv.investor_id,
    text,
    mid,
  ]);
  return row;
}

export async function listMemories(userId: string) {
  return q("SELECT * FROM app.memories WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200", [userId]);
}

/** Approve, reject (approved=false), edit or delete (delete=true) one of the user's memories. */
export async function patchMemory(userId: string, body: { id?: unknown; approved?: unknown; fact?: unknown; delete?: unknown }) {
  const id = Number(body.id);
  if (!Number.isInteger(id)) throw new BadRequest("id is required.");
  if (body.delete === true) {
    const rows = await q("DELETE FROM app.memories WHERE id = $1 AND user_id = $2 RETURNING id", [id, userId]);
    if (!rows.length) throw new NotFound(`Memory ${id} not found.`);
    return { deleted: id };
  }
  if (body.approved !== undefined && typeof body.approved !== "boolean") throw new BadRequest("approved must be a boolean.");
  if (body.fact !== undefined && (typeof body.fact !== "string" || !body.fact.trim())) throw new BadRequest("fact must be a non-empty string.");
  const [row] = await q(
    "UPDATE app.memories SET approved = COALESCE($3, approved), fact = COALESCE($4, fact) WHERE id = $1 AND user_id = $2 RETURNING *",
    [id, userId, typeof body.approved === "boolean" ? body.approved : null, typeof body.fact === "string" ? body.fact.trim().slice(0, 1000) : null],
  );
  if (!row) throw new NotFound(`Memory ${id} not found.`);
  return row;
}

/** Approved memories for the system prompt: the user's general ones plus those for the selected investor. */
export async function approvedMemories(userId: string, investorId?: string): Promise<string[]> {
  const rows = await q<{ fact: string }>(
    "SELECT fact FROM app.memories WHERE user_id = $1 AND approved AND (investor_id IS NULL OR investor_id = $2) ORDER BY created_at DESC LIMIT 20",
    [userId, investorId ?? null],
  );
  return rows.map((r) => r.fact);
}
