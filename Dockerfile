# syntax=docker/dockerfile:1

# ── Dependencies (production only) ────────────────────────────────────────────
FROM oven/bun:1-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# ── whisper.cpp (speech-to-text) ──────────────────────────────────────────────
# Built on the same Alpine base as the runtime, as one static binary.
FROM oven/bun:1-alpine AS whisper
ARG WHISPER_VERSION=1.9.6
ARG TARGETARCH
RUN apk add --no-cache build-base cmake git
RUN git clone --depth 1 --branch v${WHISPER_VERSION} https://github.com/ggml-org/whisper.cpp /src
WORKDIR /src
# GGML_NATIVE=OFF: don't tune for the build machine's CPU, so the image runs on
# other servers. On amd64, AVX2/FMA (any x86 server CPU since ~2013) are
# enabled explicitly, since they make transcription several times faster.
RUN if [ "$TARGETARCH" = "amd64" ]; then X86="-DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON"; fi; \
    cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF $X86 \
      -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF \
 && cmake --build build -j --config Release --target whisper-cli \
 && strip build/bin/whisper-cli

# ── Runtime ───────────────────────────────────────────────────────────────────
FROM oven/bun:1-alpine
WORKDIR /app

# ffmpeg extracts the screenshots and the audio; ImageMagick 7 (`magick`)
# builds the PDF in parts, which qpdf joins; libstdc++ and libgomp are
# whisper-cli's runtime libraries. curl is used by the health check.
RUN apk add --no-cache ffmpeg imagemagick imagemagick-pdf qpdf curl libstdc++ libgomp

COPY --from=whisper /src/build/bin/whisper-cli /usr/local/bin/whisper-cli

# The speech model. base.en: 142 MB, English. Others: https://huggingface.co/ggerganov/whisper.cpp
# (a non-.en model also needs WHISPER_LANGUAGE, e.g. "auto").
ARG WHISPER_MODEL_NAME=base.en
RUN mkdir -p /app/models \
 && curl -fsSL -o /app/models/ggml-${WHISPER_MODEL_NAME}.bin \
      https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${WHISPER_MODEL_NAME}.bin \
 && chmod -R a+rX /app/models

# PocketBase runs as a separate service; set POCKETBASE_URL, PB_SUPERUSER_EMAIL
# and PB_SUPERUSER_PASSWORD at deploy time.
ENV NODE_ENV=production \
    PORT=3000 \
    WHISPER_MODEL=/app/models/ggml-${WHISPER_MODEL_NAME}.bin

COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
COPY scripts ./scripts

# Videos are processed in temporary folders under /tmp; everything that is
# kept lives in PocketBase, so this container needs no persistent volume.
USER bun

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS "http://localhost:${PORT}/health" || exit 1

CMD ["bun", "run", "src/index.ts"]
