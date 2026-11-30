// Tool registry: concatenates each module's tools. Keep this file to imports and arrays only.
import type { OfflineRoute, ToolDef } from "./types.js";
import { CORE_TOOLS } from "./core.js";
import * as twin from "./twin.js";
import * as approvals from "./approvals.js";
import * as prediction from "./prediction.js";
import * as alerts from "./alerts.js";
import * as documents from "./documents.js";
import * as reports from "./reports.js";
import * as analytics from "./analytics.js";
import * as recommendations from "./recommendations.js";
import * as wallet from "./wallet.js";

const MODULES = [twin, approvals, prediction, alerts, documents, reports, analytics, recommendations, wallet];

export const TOOLS: ToolDef[] = [...CORE_TOOLS, ...MODULES.flatMap((m) => m.TOOLS)];
export const OFFLINE_ROUTES: OfflineRoute[] = MODULES.flatMap((m) => m.OFFLINE_ROUTES);
export const toolByName = new Map(TOOLS.map((t) => [t.name, t]));

export type { ToolCtx, ToolDef, ToolResult, OfflineRoute, OfflineCall, OfflineScope } from "./types.js";
export { actionRule, maskPii, arr, SRC, scopeSchema, scopeFrom } from "./core.js";
