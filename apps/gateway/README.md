# apps/gateway

The one deployed Cloudflare Worker for the whole collection. Owns:

- `wrangler.jsonc` — the only real Cloudflare config left in this repo (KV, D1, Analytics Engine,
  the retired Durable Object bindings, the one Custom Domain route).
- `src/servers.ts` — the server registry: URL slug → the function that builds that server, served
  statelessly with `createMcpHandler`. See
  [`docs/ADDING_A_SERVER.md`](../../docs/ADDING_A_SERVER.md) §6 for how to register a new server.
- `src/index.ts` — composes `buildMultiServerOAuthWorker` (`@iolab/mcp-kit/oauth`) over the registry and
  the mounted portal (`@iolab/portal`). Re-exports the retired Durable Object stubs
  (`src/retired-durable-objects.ts`), since `wrangler.jsonc`'s bindings must resolve against a
  top-level export of this module until a `deleted_classes` migration removes them.
- `src/env.d.ts` — the one place every secret (`MCP_SHARED_TOKEN`, `PORTAL_URL`, `ENCRYPTION_KEY`,
  `BASE_DOMAIN`, `ACCESS_*`, `WAYBACK_PROXY_*`) is hand-typed. Neither `servers` nor
  `apps/portal` declares these — see [`CLAUDE.md`](../../CLAUDE.md) for the full split.

See [`docs/SETUP.md`](../../docs/SETUP.md) for provisioning and deploying your own instance, and the
repo root [`README.md`](../../README.md#architecture) for the overall architecture diagram.

## Local development

```bash
pnpm exec wrangler types
cp .dev.vars.example .dev.vars   # fill in real values — never commit .dev.vars
pnpm exec wrangler dev
```

`wrangler dev` serves **https** (`dev.local_protocol` in `wrangler.jsonc`), at `https://localhost:8787`
with a self-signed certificate (`curl -k`). The OAuth library refuses a plain-http issuer on any host
but localhost, and the Worker sees the route's hostname here, so plain http would only redirect.

## Testing

`pnpm exec vitest run` — against a real `workerd` runtime via `@cloudflare/vitest-plugin`,
pointed at this package's own `wrangler.jsonc`. `test/oauth.test.ts` and
`test/multi-server-security.test.ts` are the consolidated OAuth flow and multi-server-specific
security suites (see their own top comments for what moved from where); `test/bearer.test.ts` and
`test/portal.test.ts` cover the static bearer-token gate and the portal mount respectively.
`servers/vitest.config.ts` points its workerd project's `wrangler.configPath` at this package's
`wrangler.jsonc` too. Most server tests run in plain Node and need no config at all.
