// PF-06 / PF-08: conversation persistence (round trip, search, owner isolation, server-side history, feedback and
// memories) and the Gemini budget grounding cost. Runs on its own throwaway database; needs no dataset.
process.env.PG_DB_NAME = `securea_test_conv_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";
process.env.GEMINI_BUDGET_USD = "0.05";
process.env.GEMINI_BUDGET_RESERVE_USD = "0";
process.env.GEMINI_GROUNDING_COST_PER_CALL = "0.035";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

const { closeDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const store = await import("../../src/conversations/store.js");
const budget = await import("../../src/llm/budget.js");
const { memoryContext } = await import("../../src/agent/agent.js");

before(async () => {
  await migrate();
});

after(async () => {
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

describe("conversations", () => {
  let convId = "";
  let answerId = 0;

  it("round-trips a conversation with blocks, sources, tools and engine", async () => {
    const c = await store.createConversation("U1", "INV001", store.fallbackTitle("How has Rajesh's portfolio performed over the last year please"));
    convId = c.id;
    assert.equal(c.title, "How has Rajesh's portfolio performed over");
    await store.addMessage(c.id, { role: "user", text: "How has Rajesh's portfolio performed?" });
    const a = await store.addMessage(c.id, { role: "assistant", text: "It returned 12.4% (TWR).", blocks: [{ type: "kpis", items: [] }], sources: [{ label: "holdings", detail: "x" }], toolsUsed: ["get_performance"], engine: "offline" });
    answerId = a.id;
    const got = await store.getConversation("U1", c.id);
    assert.equal(got.messages.length, 2);
    assert.deepEqual(got.messages[1].blocks, [{ type: "kpis", items: [] }]);
    assert.deepEqual(got.messages[1].tools_used, ["get_performance"]);
    assert.equal(got.messages[1].engine, "offline");
  });

  it("searches titles and message text, own conversations only", async () => {
    const other = await store.createConversation("U2", null, "Mandate breach check");
    await store.addMessage(other.id, { role: "user", text: "Any mandate breaches for Rajesh?" });
    const mine = await store.listConversations("U1", { q: "returned" });
    assert.deepEqual(mine.map((c) => c.id), [convId]);
    assert.equal((await store.listConversations("U1", { q: "mandate" })).length, 0);
    assert.equal((await store.listConversations("U2", { q: "mandate" })).length, 1);
    await assert.rejects(store.listConversations("U1", { limit: 0 }), (e: any) => e.statusCode === 400);
    await assert.rejects(store.listConversations("U1", { before: "not a date" }), (e: any) => e.statusCode === 400);
  });

  it("isolates users: another user cannot read, change, delete or rate", async () => {
    await assert.rejects(store.getConversation("U2", convId), (e: any) => e.statusCode === 404);
    await assert.rejects(store.updateConversation("U2", convId, { title: "x" }), (e: any) => e.statusCode === 404);
    await assert.rejects(store.deleteConversation("U2", convId), (e: any) => e.statusCode === 404);
    await assert.rejects(store.setFeedback("U2", convId, answerId, 1), (e: any) => e.statusCode === 404);
    await assert.rejects(store.loadHistory("U2", convId), (e: any) => e.statusCode === 404);
  });

  it("loads the last 12 turns server-side, oldest first", async () => {
    const c = await store.createConversation("U1", null, "long");
    for (let i = 0; i < 15; i++) await store.addMessage(c.id, { role: i % 2 ? "assistant" : "user", text: `turn ${i}` });
    const h = await store.loadHistory("U1", c.id);
    assert.equal(h.length, store.HISTORY_TURNS);
    assert.equal(h[0].text, "turn 3");
    assert.equal(h.at(-1)!.text, "turn 14");
  });

  it("records feedback and remembered facts, which reach the prompt labelled as user context", async () => {
    const f = await store.setFeedback("U1", convId, answerId, -1, "wrong period");
    assert.equal(f.feedback, -1);
    await assert.rejects(store.setFeedback("U1", convId, answerId, 5), (e: any) => e.statusCode === 400);
    const m = await store.remember("U1", convId, answerId, "Rajesh prefers quarterly reviews");
    assert.equal(m.approved, true);
    assert.deepEqual(await store.approvedMemories("U1", "INV001"), ["Rajesh prefers quarterly reviews"]);
    assert.deepEqual(await store.approvedMemories("U2", "INV001"), []);
    await store.patchMemory("U1", { id: m.id, approved: false });
    assert.deepEqual(await store.approvedMemories("U1", "INV001"), []);
    assert.match(memoryContext(["a fact"]), /User-provided context/);
    assert.equal(memoryContext([]), "");
  });

  it("updates, archives and deletes own conversations", async () => {
    const u = await store.updateConversation("U1", convId, { title: "Renamed", archived: true });
    assert.equal(u.title, "Renamed");
    assert.equal((await store.listConversations("U1", { q: "returned" })).length, 0);
    assert.equal((await store.listConversations("U1", { q: "returned", includeArchived: true })).length, 1);
    await store.deleteConversation("U1", convId);
    await assert.rejects(store.getConversation("U1", convId), (e: any) => e.statusCode === 404);
  });
});

describe("Gemini budget grounding cost (PF-08)", () => {
  it("charges per grounded call and trips the cap", async () => {
    budget.resetSpendCache();
    assert.equal(budget.costOf(0, 0, 2), 0.07);
    assert.equal(await budget.llmAllowed(), true);
    const c = await budget.recordLlmUsage({ model: "test", purpose: "market_intel", inputTokens: 0, outputTokens: 0, groundingCalls: 1 });
    assert.equal(c, 0.035);
    assert.equal(await budget.llmAllowed(), true); // 0.035 < 0.05
    await budget.recordLlmUsage({ model: "test", purpose: "market_intel", inputTokens: 0, outputTokens: 0, groundingCalls: 1 });
    assert.equal(await budget.llmAllowed(), false);
    const s = await budget.usageSummary();
    assert.equal(s.exhausted, true);
    assert.equal(s.prices.groundingPerCall, 0.035);
    assert.equal((s.byPurpose as any[])[0].purpose, "market_intel");
  });
});
