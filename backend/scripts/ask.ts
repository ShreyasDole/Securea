import { loadPrincipal } from "../src/auth/principal.js";
import { runAgent } from "../src/agent/agent.js";
import { closeDb } from "../src/db/client.js";
const [user, msg, inv] = process.argv.slice(2);
const p = await loadPrincipal(user);
console.log(`\n>>> ${p.name} (${p.roleName}): ${msg}`);
await runAgent({ principal: p, message: msg, investorId: inv }, (e) => {
  if (e.type === "block") console.log(`  [block:${e.block.type}]`);
  else if (e.type === "step") console.log(`  · ${e.text}`);
  else if (e.type === "text") console.log(`  ${e.delta}`);
  else if (e.type === "followups") console.log(`  follow-ups: ${e.items.join(" | ")}`);
  else if (e.type === "done") console.log(`  done engine=${e.engine} tools=${e.toolsUsed.join(",")}`);
  else if (e.type === "error") console.log("  ERROR", e.message);
});
await closeDb();
