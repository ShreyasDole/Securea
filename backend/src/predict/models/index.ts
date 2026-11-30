// Registry of prediction model specs. Each model module adds one export line (additive edits only).
export { SIP_SPECS, scoreAllSips, getSipOutlook } from "./sip.js";
export { RETENTION_SPECS, scoreRetention, getRetentionView, getHealth } from "./retention.js";

// Generic specs trained by predict/run.ts trainAll() through ml/trainer.ts trainAndScore. Model agents: append your
// TargetSpec objects here (import them above), e.g. SPECS.push(...MY_TARGET_SPECS).
import type { TargetSpec } from "../ml/index.js";
export const SPECS: TargetSpec[] = [];
import { SIP_TARGET_SPECS } from "./sip-specs.js"; SPECS.push(...SIP_TARGET_SPECS);
import { RETENTION_TARGET_SPECS } from "./retention.js"; SPECS.push(...RETENTION_TARGET_SPECS);
import { GROWTH_SPECS } from "./growth-specs.js"; SPECS.push(...GROWTH_SPECS);
