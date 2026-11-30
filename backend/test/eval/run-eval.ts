// Runs the 93 conversation_eval questions through the agent and scores them. Usage: npm run eval
//   EVAL_ENGINE=offline (default) | gemini     which planner answers
//   EVAL_ONLY=Q001,Q002 or EVAL_ONLY=MANDATE    run a subset by id or intent
//   EVAL_SHOW=1                                 print each answer, for debugging
//   EVAL_MIN_PASS=90                            exit 1 if the pass rate (%) is lower: a quality gate for CI
// Writes test/eval/report.md. The report carries no wall-clock time, so it diffs cleanly between runs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse/sync";
import { config } from "../../src/config.js";
import { closeDb } from "../../src/db/client.js";
import { loadPrincipal } from "../../src/auth/principal.js";
import { runAgent } from "../../src/agent/agent.js";
import type { AgentEvent } from "../../src/agent/types.js";
import { parseQuestion, scoreAnswer, type Answer, type EvalQuestion, type Score } from "./score.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const engine = process.env.EVAL_ENGINE === "gemini" ? "gemini" : "offline";

export function loadQuestions(): EvalQuestion[] {
  const raw = fs.readFileSync(path.join(config.dataDir, "conversation_eval.csv"), "utf8").replace(/^﻿/, "");
  return (parse(raw, { columns: true, skip_empty_lines: true }) as Record<string, string>[]).map(parseQuestion);
}

export async function ask(q: EvalQuestion): Promise<Answer> {
  const events: AgentEvent[] = [];
  try {
    const principal = await loadPrincipal(q.userId);
    // The UI passes the investor the user has open; other scopes are named in the question itself.
    const investorId = /^INV\d{3}$/.test(q.scope) ? q.scope : undefined;
    await runAgent({ principal, message: q.question, investorId }, (e) => events.push(e), { engine });
  } catch (e: any) {
    return { text: "", blocks: [], tools: [], error: e.message };
  }
  const done: any = events.find((e) => e.type === "done");
  const err: any = events.find((e) => e.type === "error");
  return {
    text: events.filter((e: any) => e.type === "text").map((e: any) => e.delta).join("\n"),
    blocks: events.filter((e: any) => e.type === "block").map((e: any) => e.block),
    tools: (done?.toolsUsed ?? []) as string[],
    error: err && !done ? err.message : undefined,
  };
}

interface Result {
  q: EvalQuestion;
  a: Answer;
  s: Score;
}

const pctOf = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(0)}%` : "n/a");
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

function table(rows: Result[], by: (r: Result) => string): string {
  const groups = new Map<string, Result[]>();
  for (const r of rows) (groups.get(by(r)) ?? groups.set(by(r), []).get(by(r))!).push(r);
  const lines = ["| | n | pass | tool | value | mention | not-do |", "|---|---|---|---|---|---|---|"];
  for (const [k, rs] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const c = (f: (x: Result) => boolean) => pctOf(rs.filter(f).length, rs.length);
    lines.push(`| ${k} | ${rs.length} | ${c((x) => x.s.pass)} | ${c((x) => x.s.tool.ok)} | ${c((x) => x.s.golden.ok)} | ${c((x) => x.s.mention.ok)} | ${c((x) => x.s.notDo.ok)} |`);
  }
  return lines.join("\n");
}

export function renderReport(results: Result[]): string {
  const n = results.length;
  const passed = results.filter((r) => r.s.pass).length;
  const fails = results.filter((r) => !r.s.pass);
  const missingTools = new Map<string, string[]>();
  for (const r of fails) for (const m of r.s.tool.detail.match(/missing tool: (.*)$/)?.[1].split(", ") ?? []) (missingTools.get(m) ?? missingTools.set(m, []).get(m)!).push(r.q.id);

  const out = [
    "# Evaluation report",
    "",
    `Engine: **${engine}** · data as of ${config.today} · ${n} question(s)`,
    "",
    `## Overall: ${passed}/${n} pass (${pctOf(passed, n)})`,
    "",
    "A question passes only when all four checks hold: the expected tools were called, the golden value is in the answer, every `must_mention` phrase is covered, and no `must_not_do` behaviour happened.",
    "",
    "| check | pass |",
    "|---|---|",
    `| tool match | ${pctOf(results.filter((r) => r.s.tool.ok).length, n)} |`,
    `| golden value | ${pctOf(results.filter((r) => r.s.golden.ok).length, n)} |`,
    `| must_mention | ${pctOf(results.filter((r) => r.s.mention.ok).length, n)} |`,
    `| must_not_do | ${pctOf(results.filter((r) => r.s.notDo.ok).length, n)} |`,
    "",
    "## By intent",
    "",
    table(results, (r) => r.q.intent),
    "",
    "## By difficulty",
    "",
    table(results, (r) => r.q.difficulty),
    "",
  ];
  if (missingTools.size) {
    out.push("## Tools that do not exist yet", "", ...[...missingTools].map(([t, ids]) => `- \`${t}\`: ${ids.join(", ")}`), "");
  }
  out.push(`## Failures (${fails.length})`, "");
  for (const r of fails) {
    out.push(`### ${r.q.id} · ${r.q.intent} · ${r.q.role}`, "", `> ${cell(r.q.question)}`, "");
    for (const [k, d] of [["tool", r.s.tool], ["value", r.s.golden], ["mention", r.s.mention], ["not-do", r.s.notDo]] as const)
      if (!d.ok) out.push(`- **${k}**: ${cell(d.detail)}`);
    out.push(`- tools called: ${r.a.tools.join(", ") || "none"}`, `- answer: ${cell(r.a.text).slice(0, 280)}`, "");
  }
  return out.join("\n");
}

async function main() {
  const only = (process.env.EVAL_ONLY ?? "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
  const qs = loadQuestions().filter((q) => !only.length || only.includes(q.id) || only.includes(q.intent));
  const results: Result[] = [];
  for (const q of qs) {
    const a = await ask(q);
    const s = scoreAnswer(q, a);
    results.push({ q, a, s });
    console.log(`${s.pass ? "PASS" : "FAIL"} ${q.id} ${q.intent.padEnd(13)} ${q.question.slice(0, 60)}`);
    if (process.env.EVAL_SHOW) console.log(`  tools: ${a.tools.join(", ") || "none"}\n  answer: ${a.text}\n`);
  }
  const report = renderReport(results);
  if (!only.length) fs.writeFileSync(path.join(here, "report.md"), report + "\n");
  const passed = results.filter((r) => r.s.pass).length;
  const rate = results.length ? (passed / results.length) * 100 : 0;
  console.log(`\n${passed}/${results.length} pass (${rate.toFixed(1)}%)${only.length ? " [subset: report.md not written]" : " → test/eval/report.md"}`);
  await closeDb();
  const min = Number(process.env.EVAL_MIN_PASS ?? 0);
  if (min && rate < min) {
    console.error(`Below the EVAL_MIN_PASS gate of ${min}%.`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
