// Vercel entry: hands each request to the Fastify instance built in src/server.ts.
import app from "../src/server.js";

export default async function handler(req: any, res: any) {
  await app.ready();
  app.server.emit("request", req, res);
}
