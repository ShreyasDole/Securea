# SECUREA backend: TypeScript run with tsx on Node 22. Connects to PostgreSQL (PG_* variables); it does not bundle a database.
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
COPY docker-entrypoint.sh ./docker-entrypoint.sh
# strip CRLF in case the script was checked out on Windows (otherwise: "exec ./docker-entrypoint.sh: no such file or directory")
RUN sed -i 's/\r$//' docker-entrypoint.sh && chmod +x docker-entrypoint.sh && mkdir -p /app/.uploads && chown -R node:node /app
# data/ (the CSV dataset) is mounted at /app/data by docker-compose; uploads persist in a volume
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["node_modules/.bin/tsx", "src/server.ts"]
