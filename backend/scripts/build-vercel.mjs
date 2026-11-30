// Bundles serverless/handler.ts (the Fastify app) into api/index.js so Vercel needs no TypeScript build.
import { build } from "esbuild";
await build({ entryPoints: ["serverless/handler.ts"], outfile: "api/index.js", bundle: true, platform: "node", format: "esm", target: "node22", packages: "external", logLevel: "info" });
// import.meta.url-relative assets the bundle expects beside itself (api/schema, api/views.sql).
import { cpSync } from "node:fs";
cpSync("src/db/schema", "api/schema", { recursive: true });
cpSync("src/db/views.sql", "api/views.sql");
