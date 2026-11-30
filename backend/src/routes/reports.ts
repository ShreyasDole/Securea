// Report and export routes (owner: Shreyas).
//   POST   /api/reports                 generate a report { type, scope_kind?, scope_id?, investor_id?, period? }
//   GET    /api/reports                 the caller's reports
//   GET    /api/reports/:id             the stored report (sections, blocks, sources) for the in-app preview
//   GET    /api/reports/:id.pdf         PDF, as-of and sources in every page footer       (needs EXPORT_FILE)
//   GET    /api/reports/:id.xlsx        XLSX, one sheet per table                         (needs EXPORT_FILE)
//   GET    /api/export?tool=&format=csv|xlsx&...tool arguments    any table the tools produce, as CSV or XLSX (needs EXPORT_FILE)
//   POST   /api/report-schedules        { cron, type, scope_kind?, scope_id?, period? }
//   GET    /api/report-schedules        the caller's schedules
//   DELETE /api/report-schedules/:id
//   POST   /api/report-schedules/:id/run   run it now
import type { FastifyInstance } from "fastify";
import { principalOf } from "../auth/request.js";
import { AccessDenied, accessibleInvestors, type Principal } from "../auth/principal.js";
import { isReportType } from "../reports/build.js";
import { renderPdf } from "../reports/pdf.js";
import { auditExport, generateReport, openReport, reportBlock, requireExport } from "../reports/service.js";
import { runSchedule, parseCron, startScheduler } from "../reports/scheduler.js";
import { createSchedule, deleteSchedule, getSchedule, listReports, listSchedules, migrateReports } from "../reports/store.js";
import { blocksToTables, dataRowsTable, toCsv } from "../reports/tables.js";
import { reportXlsx, tablesXlsx } from "../reports/xlsx.js";
import { REPORT_TYPES } from "../reports/types.js";
import { toolByName } from "../tools/index.js";

/** Read-only data tools whose tables may be exported. Profile and CRM tools are left out: they carry personal data. */
const EXPORTABLE = new Set([
  "get_holdings",
  "get_transactions",
  "get_portfolio_overview",
  "get_performance",
  "check_mandate",
  "get_data_quality",
  "get_reconciliation",
  "get_exposure",
  "get_fixed_income",
  "scenario_rate_shock",
  "get_prices",
  "get_news",
  "get_attribution",
  "get_goal_progress",
  "who_holds",
  "compare",
  "compare_snapshots",
]);

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80);

const coerce = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v.includes(",") && /^[A-Z_,]+$/.test(v)) return v.split(",");
  return v;
};

const send400 = (reply: any, msg: string) => reply.code(400).send({ error: msg });

export async function registerReportRoutes(app: FastifyInstance, principalOf: (req: any) => Promise<Principal>) {
  const ctxOf = (p: Principal, investorId?: string) => ({ principal: p, defaultInvestorId: investorId });

  app.post("/api/reports", async (req, reply) => {
    const p = await principalOf(req);
    const b = (req.body ?? {}) as any;
    const type = String(b.type ?? "").toUpperCase();
    if (!isReportType(type)) return send400(reply, `type must be one of ${REPORT_TYPES.join(", ")}.`);
    try {
      const r = await generateReport({ type, scope: { kind: b.scope_kind, id: b.scope_id }, period: b.period ?? null, investorId: b.investor_id }, ctxOf(p, b.investor_id));
      return reply.code(201).send({ ...reportBlock(r), createdAt: r.createdAt });
    } catch (e: any) {
      if (e instanceof AccessDenied) throw e;
      return send400(reply, e.message);
    }
  });

  app.get("/api/reports", async (req) => listReports((await principalOf(req)).userId));

  app.get("/api/reports/:file", async (req, reply) => {
    const p = await principalOf(req);
    const file = String((req.params as any).file);
    const m = file.match(/^(RPT\d+)(?:\.(pdf|xlsx))?$/i);
    if (!m) return reply.code(404).send({ error: "No such report." });
    const format = m[2]?.toLowerCase();
    if (format) await requireExport(p, "REPORT", m[1].toUpperCase(), format);
    const r = await openReport(p, m[1]);
    if (!r) return reply.code(404).send({ error: `No report ${m[1].toUpperCase()}.` });
    if (!format) return r;

    const name = fileSafe(`${r.id}_${r.type}_${r.spec.asOf ?? "report"}`);
    await auditExport(p, "REPORT", r.id, format, `${r.type} for ${r.scopeLabel}`);
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Disposition", `attachment; filename="${name}.${format}"`);
    if (format === "pdf") {
      const { buffer } = await renderPdf(r.spec);
      return reply.type("application/pdf").send(buffer);
    }
    return reply.type(XLSX).send(await reportXlsx(r.spec));
  });

  app.get("/api/export", async (req, reply) => {
    const p = await principalOf(req);
    const qs = { ...(req.query as Record<string, string>) };
    const toolName = String(qs.tool ?? "");
    const format = String(qs.format ?? "csv").toLowerCase();
    const tableSel = qs.table;
    for (const k of ["tool", "format", "table", "user"]) delete qs[k];
    if (!["csv", "xlsx"].includes(format)) return send400(reply, "format must be csv or xlsx.");
    if (!EXPORTABLE.has(toolName)) return send400(reply, `tool must be one of: ${[...EXPORTABLE].join(", ")}.`);

    await requireExport(p, "EXPORT", toolName, format);
    const tool = toolByName.get(toolName)!;
    const args = Object.fromEntries(Object.entries(qs).map(([k, v]) => [k, coerce(v)]));
    let res;
    try {
      res = await tool.run(args, ctxOf(p, typeof args.investor_id === "string" ? args.investor_id : undefined));
    } catch (e: any) {
      if (e instanceof AccessDenied) {
        await auditExport(p, "EXPORT", toolName, format, "refused").catch(() => {});
        throw e;
      }
      return send400(reply, e.message);
    }

    const full = dataRowsTable(res.data, toolName);
    const tables = [...(full ? [full] : []), ...blocksToTables(res.blocks ?? [], toolName).filter((t) => !full || t.name !== full.name)];
    if (!tables.length) return send400(reply, `${toolName} produced no table to export.`);

    const d: any = res.data;
    const scope = String(d?.scope ?? args.scope_id ?? "all");
    const asOf = typeof d?.asOf === "string" ? d.asOf : typeof d?.to === "string" ? d.to : null;
    const name = fileSafe(`${toolName}_${scope}_${asOf ?? "export"}`);
    await auditExport(p, "EXPORT", toolName, format, `${scope}; ${tables.map((t) => `${t.name}: ${t.rows.length} rows`).join("; ")}`);
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Disposition", `attachment; filename="${name}.${format}"`);

    if (format === "csv") {
      const pick = tableSel == null ? tables[0] : tables.find((t) => t.name.toLowerCase() === String(tableSel).toLowerCase()) ?? tables[Number(tableSel)];
      if (!pick) return send400(reply, `No table ${tableSel}. Available: ${tables.map((t, i) => `${i}: ${t.name}`).join("; ")}.`);
      return reply.type("text/csv; charset=utf-8").send(`﻿${toCsv(pick)}`);
    }
    return reply.type(XLSX).send(await tablesXlsx(tables, { title: `${toolName} · ${scope}`, asOf, by: `${p.name} (${p.roleName})`, sources: res.sources ?? [] }));
  });

  // ── schedules ──
  const mine = async (p: Principal, id: string) => {
    const s = await getSchedule(id);
    return s && s.ownerId === p.userId ? s : null;
  };

  app.post("/api/report-schedules", async (req, reply) => {
    const p = await principalOf(req);
    const b = (req.body ?? {}) as any;
    const type = String(b.type ?? "").toUpperCase();
    if (!isReportType(type)) return send400(reply, `type must be one of ${REPORT_TYPES.join(", ")}.`);
    if (!b.cron || !parseCron(String(b.cron))) return send400(reply, "cron must be five fields: minute hour day-of-month month day-of-week, e.g. '0 8 * * 1' for Mondays at 08:00 UTC.");
    // the report runs as its owner, so the owner must be able to see what it covers; a bad scope fails now, not at 8am
    const scope = { kind: b.scope_kind as string | undefined, id: b.scope_id as string | undefined };
    if (scope.kind === "investor" && scope.id && !(await accessibleInvestors(p)).includes(scope.id)) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access investor ${scope.id}.`);
    const s = await createSchedule({ cron: String(b.cron).trim(), type, scope, period: b.period ? String(b.period).toUpperCase() : null, ownerId: p.userId });
    return reply.code(201).send(s);
  });

  app.get("/api/report-schedules", async (req) => listSchedules((await principalOf(req)).userId));

  app.delete("/api/report-schedules/:id", async (req, reply) => {
    const p = await principalOf(req);
    const s = await mine(p, (req.params as any).id);
    if (!s) return reply.code(404).send({ error: "No such schedule." });
    await deleteSchedule(s.id);
    return { deleted: s.id };
  });

  app.post("/api/report-schedules/:id/run", async (req, reply) => {
    const p = await principalOf(req);
    const s = await mine(p, (req.params as any).id);
    if (!s) return reply.code(404).send({ error: "No such schedule." });
    const r = await runSchedule(s);
    return reply.code(r.error ? 422 : 200).send(r);
  });
}

export async function register(app: FastifyInstance) {
  await migrateReports();
  await registerReportRoutes(app, principalOf);
  startScheduler((m) => app.log.info(m));
}
