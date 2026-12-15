# syntax=docker/dockerfile:1

# ── Dependencies (production only) ────────────────────────────────────────────
FROM oven/bun:1-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# ── Runtime ───────────────────────────────────────────────────────────────────
FROM oven/bun:1-alpine
WORKDIR /app

# ffmpeg extracts the screenshots; ImageMagick 7 (`magick`) builds the PDF.
# curl is used by the health check.
RUN apk add --no-cache ffmpeg imagemagick imagemagick-pdf curl

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/app/data

COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
COPY scripts ./scripts

RUN mkdir -p /app/data && chown -R bun:bun /app/data
USER bun

# Mount a persistent volume here so guides survive redeploys
VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS "http://localhost:${PORT}/health" || exit 1

CMD ["bun", "run", "src/index.ts"]
