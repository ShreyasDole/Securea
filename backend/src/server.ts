// Entry point: migrate schema `app`, then register route modules. Keep this file to registrations only.
import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { MAX_BYTES } from "./routes/documents.js";
import { migrateDocuments } from "./documents/store.js";
import { migrateWriteLayer } from "./documents/write-layer.js";
import { migrateTwinDrafts } from "./twins/create.js";
import { config } from "./config.js";
import { authMode, secretCheck, verifyToken } from "./auth/jwt.js";
import { CLIENT_ROLE, clientPathAllowed } from "./auth/request.js";
import { AccessDenied } from "./auth/principal.js";
import { migrate } from "./db/migrate.js";
import { closeDb } from "./db/client.js";
import * as core from "./routes/core.js";
import * as workbench from "./routes/workbench.js";
import * as twin from "./routes/twin.js";
import * as auth from "./routes/auth.js";
import * as approvals from "./routes/approvals.js";
import * as conversations from "./routes/conversations.js";
import * as predictions from "./routes/predictions.js";
import * as alerts from "./routes/alerts.js";
import * as documents from "./routes/documents.js";
import * as twinCreate from "./routes/twin-create.js";
import * as reports from "./routes/reports.js";
import * as analytics from "./routes/analytics.js";
import * as clientTwins from "./routes/client-twins.js";
import * as desk from "./routes/desk.js";
import * as decisions from "./routes/decisions.js";
import * as nba from "./routes/nba.js";
import * as models from "./routes/models.js";
import * as products from "./routes/products.js";
import * as presales from "./routes/presales.js";

if (authMode() === "jwt") secretCheck();
else console.warn("[auth] WARNING: AUTH_MODE=demo. The x-user-id header is trusted as identity and demo passwords may be seeded. Never use this outside local development; set AUTH_MODE=jwt and AUTH_SECRET.");
const app = Fastify({ logger: { level: "info" } });
await app.register(cors, { origin: true });
await app.register(multipart, { limits: { fileSize: MAX_BYTES, files: 10 } });

app.addHook("onRequest", async (req) => {
  // CLIENT logins reach the portal routes only (defence in depth on top of per-route checks).
  const path = req.url.split("?")[0];
  const raw = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim() || String((req.query as any)?.dl ?? "");
  if (!raw) return;
  let role: unknown;
  try {
    role = verifyToken(raw).role;
  } catch {
    return; // invalid tokens are rejected by the route's own principalOf
  }
  if (role === CLIENT_ROLE && !clientPathAllowed(path)) throw new AccessDenied("Client logins cannot use this endpoint.");
});

app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof AccessDenied) return reply.code(403).send({ error: err.message });
  if (typeof err.statusCode === "number" && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message, code: err.code });
  app.log.error({ err, reqId: _req.id }, "unhandled error");
  reply.code(500).send({ error: "Internal error.", requestId: _req.id });
});

await migrate((s) => app.log.info(s));
await migrateDocuments();
await migrateWriteLayer();
await migrateTwinDrafts();

for (const m of [core, workbench, twin, auth, approvals, conversations, predictions, alerts, documents, twinCreate, reports, analytics, clientTwins, desk, decisions, nba, models, products, presales]) {
  await m.register(app);
}

await app.listen({ port: config.port, host: "0.0.0.0" });

// A normal stop closes the HTTP server and the Postgres connection pool cleanly.
let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    try {
      await app.close();
      await closeDb();
    } finally {
      process.exit(0);
    }
  });
}
