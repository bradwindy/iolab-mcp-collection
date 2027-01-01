# Running the gateway

Lessons from running the deployed gateway that are not obvious from the code. First-time setup, the
secrets table, token lifetimes and rollback commands are in [`SETUP.md`](SETUP.md). Upstream quirks are
in each server's own README. Dates say when something was last seen.

## Check that it works

1. Read the `Deploy gateway` job's log. Its last step runs `scripts/smoke.sh` against the live host:
   landing page, OAuth metadata, and a 401 with the right challenge on every `/{slug}/mcp`.
2. Make one real tool call through a connected client, because the smoke test never signs in. A keyless
   tool is enough, for example `nz_env_get_volcano_alert_levels`.
3. After a change to caching or to Wayback, also call an `ia_wayback_*` tool. After a change to the
   proxy, call `nz_govt_search_datasets` too, because data.govt.nz goes through the same proxy.

There is no preview environment. A merge to `main` that touches anything except Markdown, `docs/` or
`LICENSE` deploys to production.

## Move to another hostname

Done once, in November 2026. What matters:

- **Every connector has to be added again.** A sign-in is bound to the exact URL
  `https://<host>/{slug}/mcp`, so it does not carry over to a new host.
- **Change `DEPLOY_DOMAIN` first** (the GitHub `production` environment secret). Each deploy sets the
  Worker's custom domains from the config, so a host attached by hand in the dashboard is dropped by the
  next deploy.
- Update the Worker secrets `PORTAL_URL` and `BASE_DOMAIN`, and `WAYBACK_PROXY_URL` if the proxy moves.
- Keep the same Cloudflare Access application and change its paths, so `ACCESS_AUD` stays valid. Once
  everyone has moved, remove the old host's paths: while both were listed, the email-code sign-in
  returned people to the old host.
- When updating an Access application through the API, read it first and send the whole body back,
  policies included. The update replaces everything.
- If the old domain will lapse, set a new `MCP_SHARED_TOKEN` afterwards. Somebody else could register the
  domain and receive requests from a client nobody updated.

## Workers KV writes

The free plan allows 1,000 KV writes a day for the whole Cloudflare account, resetting at 00:00 UTC. Past
that, every write on the account fails, including OAuth sign-ins. Only `OAUTH_KV` is written by this
Worker. On 30 November 2026 one research session read about 1,300 Wikipedia pages and used up the limit,
because tool responses were cached in KV then. That is why `cached()` uses the Workers Cache API.

Normal use is 0 to 60 writes a day (late December 2026). To see what is writing, query the
Cloudflare GraphQL API (`POST https://api.cloudflare.com/client/v4/graphql`):

```graphql
query ($account: String!, $since: Date!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      kvOperationsAdaptiveGroups(limit: 200, filter: { date_geq: $since, actionType: "write" }) {
        sum { requests }
        dimensions { date namespaceId }
      }
    }
  }
}
```

Add `datetimeHour` or `datetimeMinute` to the dimensions to match a spike to a cause. Use this for counts,
not Workers Logs, which are sampled.

## Find out who called what

Each tool call writes a `tool_call` JSON log line (server, tool, arguments cut short), and each cache
lookup a `cache_hit` or `cache_miss` line. In Workers Observability the JSON is in the event's `source`
object, not in `$metadata.message`, so filter on the whole event. The `mcp-name` request header is also
searchable.

Check a diagnosis against these logs before fixing anything. The first explanation of the November spike
blamed the transport tools, which had not been called at all.

## "Decryption failed" for some keys but not others

The stored value was saved under a different `ENCRYPTION_KEY`. Values cannot be recovered without the old
key, so enter those keys again at `/admin`. To see which ones are affected, compare dates, never values:

```sql
SELECT server, key_name, updated_at FROM credentials ORDER BY updated_at;
```

Keys saved before the encryption key changed fail, and later ones work. Seen in November 2026 with four
keys from July. If every key fails on one connector only, see the stale deployment entry in
[`SETUP.md`](SETUP.md).

## Decisions and why

| Decision | Why |
| --- | --- |
| Stateless MCP, no Durable Objects (December 2026) | No server stored anything in them. One week had 29 tool calls and 13,355 Durable Object calls |
| Tool cache in the Cache API plus isolate memory, never KV | Protects sign-ins from the account-wide write limit. The cost is that the cache is per Cloudflare location, so some repeat lookups miss |
| Concurrent calls for one cache key are not joined | In `workerd`, a request waiting on another request's fetch can fail or hang |
| 24-hour access tokens | Each refresh is two KV writes. One-hour tokens used about 260 writes a day |
| Sign-ins last 10 years, renewed on use | The OAuth library has no "never expires" setting that also extends sign-ins that already exist |
| One OAuth resource per server path | A single resource for the whole host would sign every connector out and let any token reach every server |
| Two TypeScript versions | Packages use TypeScript 7 for speed. The root copy stays on 6 until `typescript-eslint` supports 7 |
| Most server tests run in plain Node with instant retry waits | The test suite went from 66 s to 17 s. |
