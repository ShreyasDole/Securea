// Investment decisions (see decisions/engine.ts for the rules).
//   GET   /api/decisions/meta           stages, thresholds and who owns each step
//   GET   /api/decisions?scope=mine|open|all
//   GET   /api/decisions/:id            the proposal, its pre-trade checks, route, trail and what the caller may do now
//   POST  /api/decisions                { type: REBALANCE | EXCEPTION_REQUEST, portfolioId, title?, rationale?, exceptionDays?, recommendationId? }
//   PATCH /api/decisions/:id            { title?, rationale?, dropTrades?, exceptionDays? }   maker only, while a draft
//   POST  /api/decisions/:id/actions    { action, note?, mode?, investorIds? }
import type { FastifyInstance } from "fastify";
import { AccessDenied, type Principal } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { intParam } from "./validate.js";
import { act, actionsFor, canSee, createDraft, edit, eventsOf, getDecision, isOpen, listAll, MakerCheckerError, migrateDecisions, plan, STAGE_LABEL, THRESHOLDS, waitingOn, type Decision, type Stage } from "../decisions/engine.js";

export async function decisionRow(p: Principal, d: Decision) {
  const actions = await actionsFor(p, d);
  const w = waitingOn(d);
  return {
    id: d.id, type: d.type, title: d.title, portfolioId: d.portfolioId, portfolioName: d.portfolioName, stage: d.stage, stageLabel: STAGE_LABEL[d.stage], open: isOpen(d.stage),
    createdBy: d.createdBy, createdByName: d.createdByName, createdAt: d.createdAt, updatedAt: d.updatedAt, notionalInr: d.notionalInr, needsCio: d.needsCio,
    clients: d.investorIds.length, consented: Object.keys(d.consents).length, outcome: d.outcome, recommendationId: d.recommendationId,
    waitingOn: w?.label ?? null, yourMove: actions.some((a) => !a.disabledReason), blocked: actions.find((a) => a.disabledReason)?.disabledReason ?? null,
  };
}

export async function register(app: FastifyInstance) {
  await migrateDecisions();

  app.get("/api/decisions/meta", async (req) => {
    await principalOf(req);
    return {
      thresholds: THRESHOLDS,
      stages: (Object.keys(STAGE_LABEL) as Stage[]).map((s) => ({ stage: s, label: STAGE_LABEL[s] })),
      rules: [
        "Nobody approves their own work: the maker cannot review or approve, the CIO cannot also be the Compliance reviewer, and the person who books the execution cannot reconcile it.",
        `The CIO approves when the trade value is ${THRESHOLDS.cioNotionalInr.toLocaleString("en-IN")} rupees or more, or ${THRESHOLDS.cioPctOfAum}% or more of the portfolio, or when the decision is a mandate exception.`,
        "Each client's relationship manager records that client's consent before anything is executed.",
        "SECUREA never places a trade or moves money. Execution is the desk recording what it did, and a second person confirms the books agree.",
      ],
    };
  });

  app.get("/api/decisions", async (req) => {
    const p = await principalOf(req);
    const scope = String((req.query as any)?.scope ?? "open");
    const out = [];
    for (const d of await listAll()) {
      if (!(await canSee(p, d))) continue;
      const row = await decisionRow(p, d);
      if (scope === "mine" && !(row.yourMove || d.createdBy === p.userId)) continue;
      if (scope === "open" && !row.open) continue;
      out.push(row);
    }
    return out.sort((a, b) => Number(b.yourMove) - Number(a.yourMove) || Number(b.open) - Number(a.open) || b.updatedAt.localeCompare(a.updatedAt));
  });

  app.get("/api/decisions/:id", async (req, reply) => {
    const p = await principalOf(req);
    const d = await getDecision(String((req.params as any).id).toUpperCase());
    if (!d) return reply.code(404).send({ error: "No such decision." });
    if (!(await canSee(p, d))) throw new AccessDenied(`${p.name} (${p.roleName}) cannot see ${d.id}.`);
    return { ...d, stageLabel: STAGE_LABEL[d.stage], open: isOpen(d.stage), waitingOn: waitingOn(d)?.label ?? null, plan: plan(d), actions: await actionsFor(p, d), events: await eventsOf(d.id), isMaker: d.createdBy === p.userId };
  });

  app.post("/api/decisions", async (req, reply) => {
    const p = await principalOf(req);
    const b = (req.body ?? {}) as any;
    if (b.type !== "REBALANCE" && b.type !== "EXCEPTION_REQUEST") return reply.code(400).send({ error: "type must be REBALANCE or EXCEPTION_REQUEST." });
    if (!b.portfolioId || typeof b.portfolioId !== "string") return reply.code(400).send({ error: "portfolioId is required." });
    const exceptionDays = b.exceptionDays == null ? undefined : intParam(b.exceptionDays, "exceptionDays", { def: 30, min: 1, max: 180 });
    try {
      return await createDraft(p, { type: b.type, portfolioId: String(b.portfolioId).toUpperCase(), title: b.title, rationale: b.rationale, exceptionDays, recommendationId: b.recommendationId ? String(b.recommendationId) : undefined });
    } catch (e: any) {
      if (e instanceof AccessDenied) throw e;
      return reply.code(409).send({ error: e.message });
    }
  });

  app.patch("/api/decisions/:id", async (req, reply) => {
    const p = await principalOf(req);
    try {
      return await edit(p, String((req.params as any).id).toUpperCase(), (req.body ?? {}) as any);
    } catch (e: any) {
      if (e instanceof AccessDenied) throw e;
      return reply.code(409).send({ error: e.message });
    }
  });

  app.post("/api/decisions/:id/actions", async (req, reply) => {
    const p = await principalOf(req);
    const b = (req.body ?? {}) as any;
    try {
      const d = await act(p, String((req.params as any).id).toUpperCase(), String(b.action ?? ""), { note: b.note, mode: b.mode, investorIds: b.investorIds });
      return { ...d, stageLabel: STAGE_LABEL[d.stage] };
    } catch (e: any) {
      if (e instanceof MakerCheckerError) return reply.code(403).send({ error: e.message, reason: "MAKER_CHECKER" });
      if (e instanceof AccessDenied) throw e;
      return reply.code(409).send({ error: e.message });
    }
  });
}
