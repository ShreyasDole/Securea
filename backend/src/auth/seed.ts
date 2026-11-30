// Demo credentials: every ACTIVE staff user without a credential gets the demo password, and the first few investors
// get a client login (user id CL-<investor_id>). Idempotent: existing credentials are never overwritten.
import { q } from "../db/client.js";
import { publicTableExists, registerSeeder } from "../db/migrate.js";
import { authMode, hashPassword } from "./jwt.js";

export const DEMO_PASSWORD = "demo@123";
const DEMO_CLIENTS = 3;

export async function seedDemoCredentials() {
  if (authMode() !== "demo" && process.env.SEED_DEMO_USERS !== "1") return; // never seed a known password outside demo mode
  if (!(await publicTableExists("users"))) return;
  const missing = await q<{ user_id: string }>(
    `SELECT u.user_id FROM users u LEFT JOIN app.user_credentials c ON c.user_id = u.user_id
     WHERE u.status = 'ACTIVE' AND c.user_id IS NULL`,
  );
  for (const u of missing) {
    await q("INSERT INTO app.user_credentials (user_id, password_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING", [u.user_id, hashPassword(DEMO_PASSWORD)]);
  }
  if (!(await publicTableExists("investor_master"))) return;
  const investors = await q<{ investor_id: string }>("SELECT investor_id FROM investor_master ORDER BY 1 LIMIT $1", [DEMO_CLIENTS]);
  for (const i of investors) {
    const uid = `CL-${i.investor_id}`;
    await q("INSERT INTO app.client_logins (user_id, investor_id, email) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [uid, i.investor_id, `${i.investor_id.toLowerCase()}@client.securea.demo`]);
    await q("INSERT INTO app.user_credentials (user_id, password_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING", [uid, hashPassword(DEMO_PASSWORD)]);
  }
}

registerSeeder("auth-demo-credentials", seedDemoCredentials);
