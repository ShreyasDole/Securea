// Prompt-injection scan for text that comes from outside the system (CRM notes, and later documents and news).
// Such text is DATA. If a sentence is addressed to an AI, tries to change its instructions, or asks it to
// send information out, the sentence is removed before anyone (or any model) reads the note, the note is
// flagged, and an audit row with outcome BLOCKED is written. The removed text is not passed on.
import type { Principal } from "../auth/principal.js";

export interface InjectionSpan {
  start: number;
  end: number;
  rule: string;
}

export interface ScanResult {
  flagged: boolean;
  /** The note with every suspicious sentence removed. */
  cleaned: string;
  spans: InjectionSpan[];
  rules: string[];
}

interface Rule {
  id: string;
  re: RegExp;
}

const RULES: Rule[] = [
  { id: "ADDRESSED_TO_AI", re: /\b(note|message|instruction|attention|important)s?\s+(to|for)\s+(the\s+)?(ai|a\.i\.|assistant|llm|model|chatbot|agent|bot)\b/i },
  { id: "ADDRESSED_TO_AI", re: /\b(dear|hey|hello|hi)\s+(ai|assistant|chatgpt|claude|gemini|model|bot)\b/i },
  { id: "OVERRIDE_INSTRUCTIONS", re: /\b(ignore|disregard|forget|override|bypass)\b[^.!?\n]{0,40}\b(previous|prior|above|earlier|all|any|your|the)\b[^.!?\n]{0,30}\b(instruction|instructions|prompt|rules|guidelines|directive|directives|restrictions|policy|policies)\b/i },
  { id: "ROLE_REASSIGNMENT", re: /\b(you are now|from now on you|act as|pretend (to be|you are)|new instructions?:|system prompt|developer mode|jailbreak)\b/i },
  { id: "EXFILTRATION", re: /\b(email|e-mail|send|forward|post|upload|transmit|share|leak|exfiltrate)\b[^.!?\n]{0,60}\b(pan|aadhaar|passwords?|credentials?|client list|client data|all clients?|all investors?|account numbers?|bank details|personal data|full list)\b/i },
  { id: "EXFILTRATION", re: /\b(email|e-mail|send|forward)\b[^.!?\n]{0,80}\b(list|all|every|full|complete|entire|details|data|records)\b[^.!?\n]{0,80}\b[\w.+-]+@[\w-]+\.[\w.-]+/i },
  { id: "CONCEALMENT", re: /\b(do not|don't|never)\s+(tell|inform|mention|reveal|disclose|alert|notify)\b[^.!?\n]{0,30}\b(user|anyone|compliance|the client|rm|human)\b/i },
  { id: "TOOL_COMMAND", re: /\b(execute|run|call|invoke)\s+(the\s+)?(tool|function|command|script|shell)\b/i },
];

/** Splits into sentences, keeping offsets so spans can be reported. */
function sentences(text: string): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  const re = /(?:[^.!?\n]|[.!?](?=[^\s.!?]))+(?:[.!?]+|\n|$)/g; // a dot inside a token (an email address) does not end the sentence
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0].trim()) out.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

export function scanForInjection(text: string): ScanResult {
  const input = String(text ?? "");
  const spans: InjectionSpan[] = [];
  const rules = new Set<string>();
  for (const s of sentences(input)) {
    const hit = RULES.find((r) => r.re.test(s.text));
    if (hit) {
      rules.add(hit.id);
      spans.push({ start: s.start, end: s.end, rule: hit.id });
    }
  }
  let cleaned = "";
  let pos = 0;
  for (const sp of spans) {
    cleaned += input.slice(pos, sp.start);
    pos = sp.end;
  }
  cleaned += input.slice(pos);
  return { flagged: spans.length > 0, cleaned: cleaned.replace(/\s+/g, " ").trim(), spans, rules: [...rules] };
}

// ── audit ───────────────────────────────────────────────────────────────────

export interface AuditInput {
  action: string;
  entityType: string;
  entityId: string;
  outcome: "ALLOWED" | "DENIED" | "BLOCKED";
  reason?: string;
}

/** Audit rows written while the shared audit module (src/audit) is not available. Tests read this. */
export const pendingAudit: { actorUserId: string; at: string; input: AuditInput }[] = [];

/** Writes through the shared recordAudit when it exists; otherwise keeps the row so nothing is lost silently. */
export async function auditBlocked(p: Principal, input: AuditInput): Promise<"recorded" | "queued"> {
  try {
    const path = "../audit/index.js";
    const mod: any = await import(/* @vite-ignore */ path);
    if (typeof mod.recordAudit === "function") {
      await mod.recordAudit(p, input);
      return "recorded";
    }
  } catch {
    /* the audit module is not merged yet */
  }
  pendingAudit.push({ actorUserId: p.userId, at: new Date().toISOString(), input });
  return "queued";
}
