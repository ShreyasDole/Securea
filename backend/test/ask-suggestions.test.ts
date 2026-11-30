// The starter prompts on the Ask screen (frontend/components/ask/role-prompts.json): every one must work for the role that sees it.
// "Works" means the assistant reaches a tool and answers; it does not stop to ask which client or portfolio is meant, and does not fail.
// Runs on a private database built from the CSVs; the offline planner is used, so no Gemini key is needed.
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { isolateStores } from "./doc-helpers.js";

const iso = isolateStores();
const { closeDb } = await import("../src/db/client.js");
const { loadAll } = await import("../src/db/load.js");
const { offlineAsk } = await import("./helpers.js");

const root = path.resolve(import.meta.dirname, "..");
const prompts: Record<string, { lead: string; items: { label: string; icon: string; tint: string }[] } | string> = JSON.parse(
  fs.readFileSync(path.join(root, "..", "frontend", "components", "ask", "role-prompts.json"), "utf8"),
);
const USER: Record<string, string> = { ROLE_PM: "U001", ROLE_RM: "U003", ROLE_ANALYST: "U006", ROLE_COMPLIANCE: "U007", ROLE_CIO: "U011", ROLE_OPS: "U008" };
const OPENS_FILE_PICKER = "Upload a statement";
const roles = Object.keys(USER);
const entry = (k: string) => prompts[k] as { lead: string; items: { label: string; icon: string; tint: string }[] };

before(async () => {
  await loadAll(() => {});
});
after(async () => {
  await closeDb();
  await iso.cleanup();
});

describe("role-based starter prompts", () => {
  it("every role that may use Ask has exactly four distinct prompts, and so does the fallback", () => {
    const caps = fs.readFileSync(path.join(root, "data", "role_capabilities.csv"), "utf8").split(/\r?\n/);
    const mayAsk = [...new Set(caps.filter((l) => /,ASK_SECUREA,Y$/.test(l)).map((l) => l.split(",")[0]))];
    for (const r of mayAsk) assert.ok(prompts[r], `${r} may use Ask but has no starter prompts`);
    for (const k of [...roles, "FALLBACK"]) {
      const e = entry(k);
      assert.equal(e.items.length, 4, k);
      assert.equal(new Set(e.items.map((i) => i.label)).size, 4, `${k} repeats a prompt`);
      assert.ok(e.lead.length > 10);
    }
  });

  it("prompts are different for different roles (they are not one list under six names)", () => {
    const sets = roles.map((r) => entry(r).items.map((i) => i.label).sort().join("|"));
    assert.equal(new Set(sets).size, roles.length);
  });

  for (const role of roles) {
    for (const [i, item] of entry(role).items.entries()) {
      if (item.label === OPENS_FILE_PICKER) continue;
      it(`${role} #${i + 1}: "${item.label}" gets a real answer`, async () => {
        const r = await offlineAsk(USER[role], item.label);
        assert.ok(r.tools.length >= 1, "no tool was used");
        assert.ok(!r.events.some((e: any) => e.type === "error"), JSON.stringify(r.events.find((e: any) => e.type === "error")));
        assert.ok(!/couldn't complete|which (portfolio|investor|client)/i.test(r.text), `the assistant stopped to ask or failed: ${r.text.slice(0, 160)}`);
        assert.ok(r.text.length > 20, "an answer was given");
      });
    }
  }
});
