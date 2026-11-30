// The one HTTP error handler, used by server.ts and by the tests so they cannot drift apart.
//   AccessDenied                      403
//   an error with a statusCode < 500  that status (Fastify's own 400s, and BadInput from routes/validate.ts)
//   anything else                     500, logged
import type { FastifyReply, FastifyRequest } from "fastify";
import { AccessDenied } from "./auth/principal.js";

export function httpErrorHandler(log: { error: (e: unknown) => void }) {
  return (err: any, _req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof AccessDenied) return reply.code(403).send({ error: err.message });
    if (typeof err.statusCode === "number" && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message, code: err.code });
    log.error(err);
    return reply.code(500).send({ error: err.message });
  };
}
