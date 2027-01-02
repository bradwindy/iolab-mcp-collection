# Deploying your own instance

This collection is built for one operator (you) running your own private fleet of MCP servers,
served from **one Cloudflare Worker** (`apps/gateway`) on **one hostname**. There's no multi-tenant
mode — every resource below (D1 database, KV namespace, Access application, domain) is yours alone.
Expect this to take 20-30 minutes the first time.

## Prerequisites

- A [Cloudflare](https://dash.cloudflare.com/sign-up) account (the free plan is enough — the
  gateway's bundle size and startup time both sit comfortably within Free-plan limits).
- A domain, or a subdomain you control, added to Cloudflare as a zone (e.g. `mcp.yourdomain.com`). You
  don't need a dedicated domain — a subdomain of one you already manage on Cloudflare works fine.
- Node.js 22+ and [pnpm](https://pnpm.io/installation) (`corepack enable pnpm` if you have Node's
  corepack available).
- The [Cloudflare Zero Trust](https://developers.cloudflare.com/cloudflare-one/) dashboard enabled for
  your account (any account gets a free Zero Trust org the first time you visit
  `https://dash.cloudflare.com/?to=/:account/access` or `<your-team-name>.cloudflareaccess.com`) and at
  least one identity provider configured — the simplest is the built-in **One-time PIN** (email OTP),
  which needs no external IdP setup.

## 1. Clone and install

```bash
git clone https://github.com/bradwindy/nz-mcp-collection.git
cd nz-mcp-collection
pnpm install
pnpm exec wrangler login
```

## 2. Provision your own Cloudflare resources

The gateway binds one D1 database, one shared cache KV namespace, and one **new** OAuth KV
namespace. Create your own — do **not** reuse the IDs already in this repo's
`apps/gateway/wrangler.jsonc`, those point at the original deployment's resources and you have no
access to them.

```bash
pnpm exec wrangler d1 create nz-mcp-credentials
# → note the returned database_id

pnpm exec wrangler kv namespace create OAUTH_KV
# → note the returned id — this MUST be a fresh namespace, not reused from anywhere else. One
# shared authorization server now covers every registered server, so one token store is correct;
# starting clean means every client re-authorizes once, which is what you want during a cutover.

# Apply the credentials schema to your new database:
pnpm exec wrangler d1 execute nz-mcp-credentials --remote --file=packages/credentials/schema.sql
```

Now update `apps/gateway/wrangler.jsonc` — replace:
- `kv_namespaces[0].id` (`OAUTH_KV`) with your **new** OAuth KV namespace id (the committed value is the
  maintainer's own namespace id, which will not exist in your account; deploy
  fails or binds the wrong namespace until you replace it)
- `d1_databases[0].database_id` with your D1 database id
- `routes[0].pattern` hostname with your own subdomain, e.g. `mcp.yourdomain.com`

## 3. Generate your secrets

```bash
# ENCRYPTION_KEY: 32 random bytes, base64-encoded (AES-256-GCM key for the credential store)
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"

# MCP_SHARED_TOKEN: the bearer token every MCP client must present
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Save both somewhere safe (a password manager, not a file in this repo) — you'll paste them in step 6,
once for the whole gateway (not once per server, as in the old per-server-Worker layout).

`BASE_DOMAIN` and `ACCESS_EMAIL` carry your domain and identity — deliberately never written to any
file in this repo (not even `wrangler.jsonc`), since a fork's domain/email are that operator's own:
- `PORTAL_URL` (secret): the full URL of this deployed gateway, e.g. `https://mcp.yourdomain.com` —
  used only to build the link in "missing credential" error messages.
- `BASE_DOMAIN` (secret): your bare base domain, e.g. `yourdomain.com` — combined with each server's
  manifest `pathPrefix` to render live links on the dashboard and Connect page.
- `ACCESS_EMAIL` (secret): your email — the one operator identity the gateway accepts, both for
  `/authorize` and for the portal's `/admin/*` routes.

## 4. Create the Cloudflare Access application, scoped to `/authorize` and `/admin`

**One** self-hosted Access application covers the whole gateway — `/authorize` and `/admin` are the
only paths gated by Cloudflare Access at the infrastructure level:

1. **Zero Trust → Access → Applications → Add an application → Self-hosted.**
2. Add three public hostname entries to the **same** application, each your gateway's hostname
   **and a path** — not the bare hostname:
   - `mcp.yourdomain.com/authorize`
   - `mcp.yourdomain.com/admin`
   - `mcp.yourdomain.com/admin/*`

   Scoping to these paths is what keeps `/{slug}/mcp`, `/token`, `/register`, and the `.well-known`
   documents public, since those are called server-to-server by claude.ai and Claude Code with no
   interactive login possible. Keeping all three entries in one application means they share one
   AUD tag (which `verifyAccessJwt` checks) and one sign-in. Without the `/admin` entries, visiting
   `/admin` directly gives a bare 403 with no sign-in prompt, and the only way to get a session is to
   open `/authorize` by hand (which then shows an "Invalid redirect URI" error, since a bare
   `/authorize` has no OAuth client parameters).
3. Add a policy: Action **Allow**, Include **Emails** → your email address (the same one you'll set
   as `ACCESS_EMAIL`).
4. Save, then copy the application's **Audience (AUD) tag** (shown on the application's overview
   page) — this is `ACCESS_AUD` below.

**This step is the one place a mistake breaks everything at once.** An Access application scoped to
the whole hostname (instead of just `/authorize` and `/admin`) intercepts `/{slug}/mcp`, `/token`, and `/register`
too — those must stay reachable without an interactive login.

| Path | Must be |
|---|---|
| `/authorize` | Behind Access (interactive login only) |
| `/{slug}/mcp` (e.g. `/nz-govt/mcp`) | Public (bearer token **or** OAuth token checked in application code) |
| `/token`, `/register` | Public (machine-to-machine). Bodies over 16 KiB get a 413, and `/register` allows 20 registrations a minute per client IP (the `REGISTER_RATE_LIMITER` binding in `wrangler.jsonc`) |
| `/.well-known/oauth-authorization-server` | Public (RFC 8414 discovery) |
| `/.well-known/oauth-protected-resource*` | Public (RFC 9728 discovery, per path) |
| `/admin`, `/admin/*` (the portal's dashboard/Connect/credential forms) | Behind the same Access application, **and** authorized again in code — see below |
| `/` (public landing page) | Public, deliberately holds no server list, no credential status, no secrets |

The portal used to be its own Worker on its own hostname, entirely covered by Access at the
infrastructure level. On the shared gateway hostname the same hostname must also keep
`/token`/`/register`/`/.well-known/*` public, so Access covers only the `/admin` paths, not the whole
hostname. Access is what sends you to the sign-in page when you open `/admin` with no session. On top
of that, `apps/portal/src/app.ts` runs `verifyAccessJwt` (the same check `/authorize` uses, from
`@iolab/mcp-kit`) against every `/admin/*` request, checking the Access JWT's signature, audience
and email, not just its presence. If the Access application's paths are ever misconfigured, that
check turns the mistake into a 403, not a credential leak.

## 5. Set the gateway's secrets

```bash
cd apps/gateway
pnpm exec wrangler types      # generates worker-configuration.d.ts from wrangler.jsonc

printf '%s' "<your MCP_SHARED_TOKEN>" | pnpm exec wrangler secret put MCP_SHARED_TOKEN
printf '%s' "<your ENCRYPTION_KEY>"   | pnpm exec wrangler secret put ENCRYPTION_KEY
printf '%s' "https://mcp.yourdomain.com" | pnpm exec wrangler secret put PORTAL_URL
printf '%s' "yourdomain.com"          | pnpm exec wrangler secret put BASE_DOMAIN
printf '%s' "you@yourdomain.com"      | pnpm exec wrangler secret put ACCESS_EMAIL
printf '%s' "<your-team-name>.cloudflareaccess.com" | pnpm exec wrangler secret put ACCESS_TEAM_DOMAIN
printf '%s' "<the /authorize Access application's AUD tag>" | pnpm exec wrangler secret put ACCESS_AUD

pnpm exec wrangler deploy
cd ../..
```

This is the **entire** secrets table now — one Worker, set once, not once per server:

| Secret | Purpose |
|---|---|
| `MCP_SHARED_TOKEN` | Static bearer token (Claude Code), works identically at every `/{slug}/mcp` path |
| `PORTAL_URL` | Link in missing-credential error messages |
| `ENCRYPTION_KEY` | Encrypt/decrypt upstream API keys |
| `BASE_DOMAIN` | Builds live URLs on the dashboard and Connect page |
| `ACCESS_TEAM_DOMAIN` | Verify the Access JWT's issuer (shared by `/authorize` and `/admin/*`) |
| `ACCESS_AUD` | Verify the Access JWT's audience |
| `ACCESS_EMAIL` | The one operator email `/authorize` and `/admin/*` accept |
| `WAYBACK_PROXY_URL` / `WAYBACK_PROXY_KEY` | Optional. Route ia-mcp's Wayback Machine calls through your own proxy, since Wayback rate-limits Cloudflare IPs. Leave unset to call Wayback directly. See `servers/ia-mcp/README.md` |

### If a custom domain's certificate gets stuck on "pending validation"

If your zone doesn't have [Total TLS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/total-tls/)
enabled, the advanced certificate Cloudflare issues for a new hostname needs `_acme-challenge` TXT
records that aren't always created automatically. Check status:

```bash
curl -s "https://api.cloudflare.com/client/v4/zones/<zone_id>/ssl/certificate_packs?status=all" \
  -H "Authorization: Bearer <your Cloudflare API token>" | jq '.result[] | select(.hosts | index("<your-hostname>"))'
```

If `status` is `pending_validation`, its `validation_records` array has the exact `txt_name`/`txt_value`
pairs to add as TXT records in your zone's DNS. Re-check after a minute or two — it flips to `active`
once Cloudflare's CA validates them. Enabling Total TLS on your zone avoids this entirely.

## 6. Get your API keys

See [API_KEYS.md](API_KEYS.md) — 14 of the 24 upstream APIs need no key and work immediately; the rest
you enter through your deployed gateway's dashboard (`https://mcp.yourdomain.com/admin`).

## 7. Connect to Claude

```bash
claude mcp add --transport http nz-govt-mcp https://mcp.yourdomain.com/nz-govt/mcp \
  --header "Authorization: Bearer <your MCP_SHARED_TOKEN>"
```

Repeat per server (`nz-govt`, `nz-culture`, `nz-stats`, `nz-geo`, `nz-environment`, `nz-transport`,
`nz-markets`), or use the **Connect** page at `https://mcp.yourdomain.com/admin/connect` (behind
Cloudflare Access), which renders the exact command for every server with the token already filled
in.

**claude.ai** (and Claude mobile) add custom connectors through an interactive browser login instead
— its first-class path is OAuth 2.1 + PKCE with Dynamic Client Registration, which every registered
server supports out of the box now (there's no more per-server opt-in step): Settings → Connectors →
**Add custom connector** → enter `https://mcp.yourdomain.com/nz-govt/mcp` (or any other registered
`/{slug}/mcp` URL) → Claude opens a browser tab, Cloudflare Access prompts you to sign in, then a
one-time consent page shows which client is asking to connect — click **Approve** — and you're
redirected back into claude.ai as connected. (This consent click is a deliberate step, not a bug: DCR
lets any client self-register, so skipping it would let a crafted link silently grant access to an
already-logged-in browser.)

**Team/Enterprise account:** an admin can add the connector the same way, so every member of the team
sees it — but only the single operator email in `ACCESS_EMAIL` can actually complete the login. This
collection is built for one operator; it does not support authorizing multiple distinct users.

### One authorization server, one token store, per-path audience enforcement

Collapsing eight Workers into one removes the isolation the old layout had "for free": each server
used to have its **own** `OAUTH_KV`, so a leak or bug in one server's OAuth storage couldn't touch
another's issued tokens. One shared authorization server means one shared token store now. It
mitigates this by treating each `/{slug}/mcp` URL as its own RFC 8707 resource: `/authorize` requires
a `resource` parameter naming exactly one registered server (cross-origin, origin-only, missing,
several different, or unregistered-path values are all rejected with a 400 before a grant is created), and
each server accepts only tokens issued for its own URL. claude.ai and Cursor send this parameter;
this is not something you need to configure. Every `/authorize` request logs the raw `resource`
value(s) it observed, so a client that doesn't send one shows up in Workers Logs.

### Token lifetimes and KV writes

Access tokens last 24 hours (`ACCESS_TOKEN_TTL_SECONDS` in `packages/mcp-kit/src/oauth.ts`; the
library default is 1 hour). Each refresh writes two `OAUTH_KV` keys, and the free plan allows 1,000
KV writes a day for the whole account, so with 1-hour tokens a handful of claude.ai connectors used
~260 writes a day. The trade-off is that a leaked access token works for up to a day. There is no
revoke button: to cut a connector off, delete its `grant:<email>:<grantId>` key and its
`token:<email>:<grantId>:*` keys in the `OAUTH_KV` namespace (Cloudflare dashboard, or
`wrangler kv key delete`). Access tokens are KV records, not self-contained JWTs, so they stop
working within about a minute (KV's cache window).

Sign-ins do not expire in practice. A grant (and its refresh token) lasts 10 years without use,
pushed out again on every refresh (`SIGN_IN_LIFETIME_SECONDS`). A dynamically registered client gets
the same 10 years, renewed once less than half is left, so an unused one lasts 5 to 10 years. The
library defaults were 30 days per sign-in, fixed from the day you signed in, and 90 days per client.
The trade-off: a leaked refresh token keeps working until you delete its grant as above, and so does
the one it replaced at the last refresh. A grant you stop using (a removed or re-added connector)
is never cleaned up on its own either, so delete old `grant:` keys you no longer need.

If you upgraded from a release that had a `DISABLE_RESOURCE_ENFORCEMENT` secret, it no longer does
anything: `wrangler secret delete DISABLE_RESOURCE_ENFORCEMENT`.

## 8. Verification / troubleshooting

```bash
# Discovery documents (should both return 200 with JSON, no auth required):
curl -s https://mcp.yourdomain.com/.well-known/oauth-authorization-server | jq
curl -s https://mcp.yourdomain.com/.well-known/oauth-protected-resource/nz-govt/mcp | jq

# Unauthenticated /nz-govt/mcp should 401 with a WWW-Authenticate challenge pointing at that
# server's own protected-resource metadata (not a shared/generic one):
curl -sI https://mcp.yourdomain.com/nz-govt/mcp -X POST | grep -i www-authenticate

# /authorize with no Access session should 302, redirecting to your team's Access login page —
# confirmed live: Access intercepts it before the Worker ever runs when the app is configured
# correctly. A bare 200 here (the consent page, unauthenticated) means the Access app isn't
# actually covering this path:
curl -sI https://mcp.yourdomain.com/authorize | grep -i "^HTTP\|^location"

# /admin and /admin/* (the portal) should also 302 to your team's Access login page. A 403 here
# instead means the Access application is missing its /admin entries (the in-code check caught the
# request, but you'll get no sign-in prompt in a browser):
curl -sI https://mcp.yourdomain.com/admin | grep -i "^HTTP\|^location"
curl -sI https://mcp.yourdomain.com/admin/connect | grep -i "^HTTP\|^location"

# / (the public landing page) should 200 with no auth at all, and mention nothing operational:
curl -s https://mcp.yourdomain.com/ | grep -c "iolab MCP fleet"
```

Common failures:

- **claude.ai never prompts a login, or `/{slug}/mcp` calls with a bearer token also 401** — the
  Access application is scoped too broadly (covers more than `/authorize`). Fix the application
  domain in step 4 to include the exact `/authorize` path.
- **`invalid_client` / `redirect_uri mismatch` during the OAuth handshake** — claude.ai registers
  itself as a new DCR client on first connection; if you removed and re-added the connector, it
  registers a new client each time. Expected, not an error, unless it recurs on every request.
- **`429 too_many_requests` from `/register`** — more than 20 client registrations from one IP in a
  minute. Wait a minute. Raise `simple.limit` in `apps/gateway/wrangler.jsonc` only if a real client
  needs it.
- **A second connector's authorization silently breaks a first one that was working** — this is
  exactly the bug `revokeExistingGrants: false` in `packages/mcp-kit/src/oauth.ts` exists to prevent
  (the OAuth library's default revokes every prior grant for the same user+client on a new grant,
  which would otherwise fire the moment claude.ai reuses one DCR client_id across two of your
  connectors on this one shared authorization server). If you see this, it's a regression — file an
  issue, don't just re-authorize and move on.
- **403 with a valid-looking Access login** — the JWT's `email` claim doesn't match your
  `ACCESS_EMAIL` secret exactly, or `ACCESS_AUD`/`ACCESS_TEAM_DOMAIN` don't match the Access
  application's own values. If `/admin` is in a separate Access application from `/authorize`, its
  AUD tag differs and every `/admin` request 403s, so keep them in one application.
- **Opening `/admin` gives a bare 403 with no sign-in prompt** — the Access application doesn't
  cover `/admin` and `/admin/*`. Add both as public hostname entries on the same application (step 4).
- **Claude Code stops working after adding a new server** — it shouldn't: the bearer bypass in
  `buildMultiServerOAuthWorker` checks the exact `MCP_SHARED_TOKEN` header, per registered path,
  before the OAuth provider ever runs. If it did break, confirm you didn't also rotate
  `MCP_SHARED_TOKEN`.
- **Every tool call on one connector fails with a credential decryption error while the same server
  works via another connection** — the failing connector is almost certainly pointing at a stale
  deployment that shares the credentials D1 but carries a different `ENCRYPTION_KEY` secret. This
  happened in production (August 2026): the pre-gateway per-server Workers
  (`nz-stats-mcp`, `nz-culture-mcp`, …, `nz-mcp-portal` at `{slug}.mcp.<domain>`) were left deployed
  after the collapse to one gateway, and a claude.ai connector created before the collapse kept
  talking to its old hostname. Every tool call surfaced a raw AES-GCM `OperationError` (now a
  `CredentialDecryptionError` with an actionable message — see `packages/credentials`). Fix: delete
  the stale Workers (`wrangler delete --name <worker>`; the credentials D1 is a separate
  resource and survives), then remove and re-add the connector against
  `https://mcp.<domain>/{slug}/mcp`. After any layout change, `wrangler deployments list --name
  <old-worker>` is the quick way to check for zombies.
- **"Forbidden: missing or invalid CSRF token" when clicking Approve** — the consent page's cookie
  (`__Host-OAUTH_CSRF`) is 10 minutes and single-flow; this fires if you took too long, opened the
  consent link in a second tab/browser, or the browser blocked the `__Host-` cookie (requires HTTPS
  and no `Domain` attribute — normal on a Cloudflare custom domain, but fails over plain HTTP in
  local `wrangler dev` testing). Every rejection response includes a short `(ref: ...)` — grep Workers
  Logs for `[authorize:<ref>]` to see the whole flow (render, submit, outcome) as one correlated
  sequence.

## Updating an existing deployment

```bash
cd apps/gateway
pnpm exec wrangler types && pnpm exec wrangler deploy
```

Bindings and secrets persist across deploys — you only need to redo steps 2-4 once, at initial
setup.

## Optional: deploy automatically on push to main

`.github/workflows/ci.yml` has a `deploy` job that redeploys the gateway whenever a push lands on
`main` (after the build/lint/typecheck/test job passes). It's disabled by default in the sense that
it fails fast without these secrets. Store them as **environment secrets**, not repository secrets:

1. **Settings → Environments → New environment**, name it `production` (the deploy job names it).
2. Under **Deployment branches and tags**, choose **Selected branches and tags** and allow only
   `main`. Optionally add yourself as a **Required reviewer**.
3. Add the three secrets below under that environment's **Environment secrets**, and delete any
   repository-level copies under **Settings → Secrets and variables → Actions**.

Why: the job's `if:` that limits deploys to `main` lives in the workflow file, which anyone who can
push a branch can edit. Repository secrets are handed to any push or same-repo pull-request run, so a
branch-only workflow could read them. Environment secrets behind a main-only branch policy cannot be.

- `CLOUDFLARE_API_TOKEN` — a token scoped to **Workers Scripts: Edit** (this account) and
  **Workers Routes: Edit** on the one zone the gateway uses (not all zones); create one at
  **My Profile → API Tokens → Create Token**.
- `CLOUDFLARE_ACCOUNT_ID` — from `wrangler whoami`.
- `DEPLOY_DOMAIN` — your bare base domain (e.g. `yourdomain.com`), substituted into
  `apps/gateway/wrangler.jsonc`'s `yourdomain.com` route placeholder at deploy time via
  `scripts/deploy.sh` (see that script for the exact mechanism). Never committed anywhere in this
  repo.

This job only deploys the gateway's Worker code and its custom domain route — it never touches
secrets, which persist from the manual initial setup above and don't need to be reset on every
deploy.

After the deploy, the job runs `scripts/smoke.sh https://mcp.<DEPLOY_DOMAIN>`. It needs no token: it
checks the landing page, the OAuth metadata, and that every `/{slug}/mcp` answers 401 with its own
`resource_metadata`. You can run it by hand the same way. If it fails, the broken version is
already live, so roll back first and look second:

```bash
cd apps/gateway
pnpm exec wrangler deployments list   # find the last good version
pnpm exec wrangler rollback           # or: wrangler rollback <version-id>
```

## Nightly upstream checks

`.github/workflows/contract.yml` runs `pnpm --filter @iolab/servers run test:contract` every night:
one real call to each keyless upstream API that GitHub runners can reach (`servers/contract/`; DigitalNZ, Environment Canterbury and data.govt.nz refuse them). When it fails it opens an issue
titled "Nightly upstream contract checks failed", or comments on the open one. It needs no secrets.
Tools that need an upstream key are not covered, because those keys live only in the encrypted
credentials store.

## Per-tool metrics

Every tool call writes one data point to the Workers Analytics Engine dataset
`iolab_mcp_tool_calls` (the `TOOL_METRICS` binding in `apps/gateway/wrangler.jsonc`, created on the
first write). Analytics Engine must first be enabled once for the account in the dashboard
(Workers & Pages > Analytics Engine), or a deploy with the binding fails with code 10089. The binding
is commented out in `wrangler.jsonc` until then. Query it with the SQL API, using a token with **Account Analytics: Read**:

```bash
curl "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/analytics_engine/sql" \
  -H "Authorization: Bearer $TOKEN" \
  --data "SELECT blob1 AS server, blob2 AS tool, SUM(_sample_interval) AS calls,
          quantileExactWeighted(0.95)(double1, _sample_interval) AS p95_ms
          FROM iolab_mcp_tool_calls WHERE timestamp > NOW() - INTERVAL '7' DAY
          GROUP BY server, tool ORDER BY p95_ms DESC"
```

The columns are listed in `packages/mcp-kit/src/metrics.ts`.
