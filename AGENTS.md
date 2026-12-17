# AGENTS.md

A [Hono](https://hono.dev) app running on Bun. The Hono app is in `src/index.ts`, whose default export is the Bun server config (`fetch`, request size limit, idle timeout); Bun serves it directly.

## Run

- `bun install`
- `bun run dev` starts the `pocketbase` Docker Compose service, then the server on http://localhost:3000 with hot reload. It is for humans; do not start it to check your work.
- `bun run up` / `bun run down` start and stop the full Docker Compose stack (`pocketbase` + `app`). The app needs a running PocketBase and the `PB_SUPERUSER_*` variables from `.env` (see `.env.example`).

## Hono CLI

Run `bunx hono --help` first, and use the CLI instead of a dev server.

## Docs

Fetch https://hono.dev/llms.txt to find the page, then fetch it with the `Accept: text/markdown` header, for example `curl -H "Accept: text/markdown" https://hono.dev/docs/guides/best-practices`.
