import { q, closeDb } from "../src/db/client.js";
const sql = process.argv[2];
console.table(await q(sql));
await closeDb();
