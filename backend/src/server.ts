// Entry point: migrate schema `app`, then register route modules. Keep this file to registrations only.
import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { MAX_BYTES } from "./routes/documents.js";
import { migrateDocuments } from "./documents/store.js";
import { migrateWriteLayer } from "./documents/write-layer.js";
import { migrateTwinDrafts } from "./twins/create.js";
import { config } from "./config.js";
import { AccessDenied } from "./auth/principal.js";
import { migrate } from "./db/migrate.js";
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

const app = Fastify({ logger: { level: "info" } });
await app.register(cors, { origin: true });
await app.register(multipart, { limits: { fileSize: MAX_BYTES, files: 10 } });

app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof AccessDenied) return reply.code(403).send({ error: err.message });
  if (typeof err.statusCode === "number" && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message, code: err.code });
  app.log.error(err);
  reply.code(500).send({ error: err.message });
});

await migrate((s) => app.log.info(s));
await migrateDocuments();
await migrateWriteLayer();
await migrateTwinDrafts();

for (const m of [core, workbench, twin, auth, approvals, conversations, predictions, alerts, documents, twinCreate, reports, analytics]) {
  await m.register(app);
}

await app.listen({ port: config.port, host: "0.0.0.0" });
