FROM oven/bun:1.4.5-alpine AS builder

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY app ./app
COPY server ./server
COPY shared ./shared
COPY scripts ./scripts
RUN bun run build

FROM oven/bun:1.4.5-alpine AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/data/xiangying-notes.sqlite

RUN mkdir -p /data && chown -R bun:bun /data /app

COPY --from=builder --chown=bun:bun /app/dist ./dist
COPY --chown=bun:bun database/schema.sql ./database/schema.sql

USER bun

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=30m --retries=3 CMD \
    port="${PORT:-3000}"; \
    port="${port#"${port%%[![:space:]]*}"}"; \
    port="${port#+}"; \
    port="${port%%[!0-9]*}"; \
    port="${port#"${port%%[!0]*}"}"; \
    exec wget -q -Y off -O /dev/null "http://127.0.0.1:${port:-3000}/api/health"

CMD ["bun", "dist/server/index.js"]
