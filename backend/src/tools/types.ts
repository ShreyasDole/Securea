import type { Principal } from "../auth/principal.js";
import type { Block, Source } from "../blocks.js";

export interface ToolCtx {
  principal: Principal;
  /** The investor selected in the UI, used when the user says "my portfolio". */
  defaultInvestorId?: string;
  /** The conversation this turn belongs to, when chat is persisted. */
  conversationId?: string;
  /** Documents the user attached to this message (already uploaded through /api/documents). */
  attachedDocumentIds?: string[];
}

export interface ToolResult {
  data: unknown;
  blocks?: Block[];
  sources?: Source[];
}

export interface ToolDef {
  name: string;
  label: (args: any) => string;
  description: string;
  parameters: Record<string, any>;
  run: (args: any, ctx: ToolCtx) => Promise<ToolResult>;
  /** Offline planner: turns this tool's data into a short answer when there is no LLM. */
  explain?: (data: any, ctx: ToolCtx) => string;
}

/** What the offline planner detected in the message. */
export interface OfflineScope {
  scope_kind?: string;
  scope_id?: string;
  investorId?: string;
}

export interface OfflineCall {
  name: string;
  args: Record<string, any>;
}

/** A module's routing rule for the offline planner. Routes are checked in order before the built-in rules. */
export interface OfflineRoute {
  /** Receives the lower-cased message. */
  match: (msg: string) => boolean;
  plan: (msg: string, scope: OfflineScope) => OfflineCall[];
}
