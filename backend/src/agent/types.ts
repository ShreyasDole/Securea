import type { Block, Source } from "../blocks.js";

export type AgentEvent =
  | { type: "step"; text: string }
  | { type: "block"; block: Block }
  | { type: "text"; delta: string }
  | { type: "sources"; sources: Source[] }
  | { type: "followups"; items: string[] }
  | { type: "error"; message: string }
  | { type: "done"; toolsUsed: string[]; engine: "gemini" | "offline" };

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}
