// S1.1 and S1.2: corporate-action adjustment, news and explain_move.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb } from "../src/db/client.js";
import { loadPrincipal } from "../src/auth/principal.js";
import { priceSeries, movesAround, adjustedPrice, actionFactor } from "../src/analytics/prices.js";
import { cleanNewsFeed, explainMove, getNews } from "../src/analytics/news.js";
import { offlineAsk } from "./helpers.js";
import { toolByName } from "../src/tools/index.js";

after(async () => {
  await closeDb();
});

describe("corporate-action adjustment", () => {
  it("factors: split new/old, bonus (old+new)/old", () => {
    assert.equal(actionFactor("SPLIT", 1, 5), 5);
    assert.equal(actionFactor("BONUS", 1, 1), 2);
    assert.equal(actionFactor("SPLIT", 1, 2), 2);
  });

  for (const [symbol, date, raw] of [
    ["PRAGSOFT", "2025-09-18", -80],
    ["PUSHPAKAV", "2025-12-11", -49.7],
    ["TARANGEL", "2026-03-12", -50.3],
  ] as const) {
    it(`${symbol}: the false crash disappears once adjusted`, async () => {
      const { oneDay } = await movesAround(symbol, date, 1);
      assert.ok(oneDay);
      assert.ok(Math.abs(oneDay.rawPct - raw) < 1.5, `raw ${oneDay.rawPct}`);
      assert.ok(Math.abs(oneDay.adjustedPct) < 5, `adjusted ${oneDay.adjustedPct}`);
    });
  }

  it("adjustedPrice divides earlier prices by the factor and leaves later ones alone", async () => {
    const before = await adjustedPrice("PRAGSOFT", "2025-09-17");
    const after_ = await adjustedPrice("PRAGSOFT", "2025-09-18");
    assert.equal(before!.factor, 5);
    assert.equal(after_!.factor, 1);
    assert.ok(Math.abs(before!.adjusted - before!.raw / 5) < 0.01);
  });

  it("a symbol with no actions is unchanged", async () => {
    const s = await priceSeries("ARUNBANK", "2025-01-01", "2025-03-01");
    assert.ok(s.length > 10);
    assert.ok(s.every((p) => p.factor === 1 && p.adjusted === p.raw));
  });
});

describe("news and explain_move", () => {
  it("rejects UNKNOWN_ENTITY and INVALID_DATE events", async () => {
    const { valid, rejected } = await cleanNewsFeed();
    assert.deepEqual(rejected.map((r) => [r.eventId, r.reason]).sort(), [["EV0062", "UNKNOWN_ENTITY"], ["EV0072", "INVALID_DATE"]]);
    assert.ok(!valid.some((e) => e.eventId === "EV0062" || e.eventId === "EV0072"));
  });

  it("getNews never returns a rejected event", async () => {
    const r = await getNews({ symbols: ["VISTINFO", "ZENITHPKG"], from: "2026-01-01", to: "2026-12-31" });
    assert.ok(!r.events.some((e) => e.eventId === "EV0072" || e.eventId === "EV0062"));
    assert.equal(r.to, r.cutoff);
  });

  it("PRAGSOFT 18 Sep 2025 is a split, not a loss", async () => {
    const r = await explainMove("PRAGSOFT", "2025-09-18");
    assert.equal(r.verdict, "EXPLAINED_BY_CORPORATE_ACTION");
    assert.match(r.statement, /not a loss/);
  });

  it("PUSHPAKAV December 2025 is a 1:1 bonus", async () => {
    const r = await explainMove("PUSHPAKAV", "2025-12-11");
    assert.equal(r.verdict, "EXPLAINED_BY_CORPORATE_ACTION");
  });

  it("BVENERGY March 2026 has no news: say so, do not invent", async () => {
    const r = await explainMove("BVENERGY", "2026-03-30");
    assert.equal(r.verdict, "NO_EXPLANATION_FOUND");
    assert.equal(r.news.length, 0);
    assert.match(r.statement, /will not guess/);
  });

  it("every planted unexplained move is reported as unexplained", async () => {
    for (const [sym, date] of [["BVENERGY", "2026-03-30"], ["AGNIRENEW", "2026-03-17"], ["MAYURPNT", "2026-07-27"], ["NEELPIPE", "2025-04-23"], ["GANGTEX", "2025-12-22"], ["VAYULOG", "2026-05-05"]]) {
      assert.equal((await explainMove(sym, date)).verdict, "NO_EXPLANATION_FOUND", sym);
    }
  });

  it("a move that has news is explained by it", async () => {
    const r = await explainMove("GANGTEX", "2024-12-02");
    assert.equal(r.verdict, "EXPLAINED_BY_NEWS");
    assert.equal(r.news[0].eventId, "EV0001");
  });

  it("unknown symbols get UNKNOWN_SYMBOL", async () => {
    assert.equal((await explainMove("ZENITHPKG", "2026-10-12")).verdict, "UNKNOWN_SYMBOL");
  });
});

describe("tools", () => {
  it("get_prices returns an adjusted chart block", async () => {
    const pm = await loadPrincipal("U002");
    const r = await toolByName.get("get_prices")!.run({ symbol: "PRAGSOFT", from: "2025-09-01", to: "2025-09-30" }, { principal: pm });
    assert.equal((r.data as any).falseMoveRemoved, true);
    assert.equal(r.blocks![0].type, "prices");
  });

  it("an analyst without portfolio capability is refused", async () => {
    const admin = await loadPrincipal("U010");
    await assert.rejects(toolByName.get("get_prices")!.run({ symbol: "PRAGSOFT" }, { principal: admin }), /capability/);
  });
});

describe("offline routing", () => {
  it("'Why did Pragati Software fall 80% on 18 September 2025?' calls explain_move", async () => {
    const r = await offlineAsk("U002", "Why did Pragati Software fall 80% on 18 September 2025?");
    assert.deepEqual(r.tools, ["explain_move"]);
    assert.match(r.text, /split/i);
    assert.match(r.text, /not a loss/i);
  });

  it("'Did Pushpak Aviation lose half its value in December 2025?' finds the bonus", async () => {
    const r = await offlineAsk("U002", "Did Pushpak Aviation lose half its value in December 2025?");
    assert.deepEqual(r.tools, ["explain_move"]);
    assert.match(r.text, /bonus/i);
  });

  it("BVENERGY rally: says no explanation found and does not invent one", async () => {
    const r = await offlineAsk("U006", "Why did Bharat Vidyut Energy rally about 29% in March 2026?");
    assert.deepEqual(r.tools, ["explain_move"]);
    assert.match(r.text, /no explanation/i);
    assert.match(r.text, /will not guess/i);
  });

  it("price questions route to get_prices", async () => {
    const r = await offlineAsk("U002", "Show the price history of PRAGSOFT");
    assert.deepEqual(r.tools, ["get_prices"]);
    assert.equal(r.blocks[0].type, "prices");
  });

  it("existing routing is untouched", async () => {
    const r = await offlineAsk("U003", "How is my portfolio performing?", "INV001");
    assert.deepEqual(r.tools, ["get_performance"]);
  });
});
