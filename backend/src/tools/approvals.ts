// Approval tools. Local write-layer implementation lives in ./local-approvals.ts until Yash's twin/changes flow replaces it.
import type { OfflineRoute, ToolDef } from "./types.js";
import { localApprovalTools } from "./local-approvals.js";

export const TOOLS: ToolDef[] = localApprovalTools;
export const OFFLINE_ROUTES: OfflineRoute[] = [];
