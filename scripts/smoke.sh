#!/usr/bin/env bash
set -euo pipefail

# Post-deploy smoke test for the gateway. Needs no secrets: it checks only what a client sees
# before it signs in, which is enough to catch a deploy that broke routing, the OAuth metadata or
# the bearer/OAuth gate.
#
# Usage: scripts/smoke.sh https://mcp.example.com
#
# For every server listed in apps/gateway/src/servers.ts it checks:
# - POST /{slug}/mcp with no token answers 401 with a Bearer challenge naming that path's metadata
# - /.well-known/oauth-protected-resource/{slug}/mcp names https://host/{slug}/mcp as its resource
# And once: the landing page answers 200, and the authorization server metadata lists S256 PKCE.

base="${1:?usage: scripts/smoke.sh <https://gateway-origin>}"
base="${base%/}"
here="$(cd "$(dirname "$0")/.." && pwd)"
mapfile -t slugs < <(grep -oE 'stateless\("[a-z0-9-]+"' "$here/apps/gateway/src/servers.ts" | cut -d'"' -f2)
[ "${#slugs[@]}" -gt 0 ] || { echo "no server slugs found in apps/gateway/src/servers.ts" >&2; exit 1; }

failures=0
fail() { echo "FAIL: $*" >&2; failures=$((failures + 1)); }
pass() { echo "ok:   $*"; }

# Retries cover a gateway that is briefly unreachable right after a deploy. They cannot tell the new
# version from the old one: Cloudflare switches versions within seconds, so the checks below run
# against the new version in practice, but this is not proof.
for attempt in 1 2 3 4 5 6; do
  status="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$base/" || true)"
  [ "$status" = "200" ] && break
  [ "$attempt" -lt 6 ] && sleep $((attempt * 5))
done
[ "$status" = "200" ] && pass "landing page 200" || fail "landing page answered $status"

as_meta="$(curl -sS --max-time 15 "$base/.well-known/oauth-authorization-server" || true)"
if [ "$(jq -r '.code_challenge_methods_supported | join(",")' <<<"$as_meta" 2>/dev/null)" = "S256" ] &&
  [ "$(jq -r '.token_endpoint' <<<"$as_meta" 2>/dev/null)" = "$base/token" ]; then
  pass "authorization server metadata"
else
  fail "authorization server metadata: $(head -c 300 <<<"$as_meta")"
fi

for slug in "${slugs[@]}"; do
  headers="$(curl -sS -D - -o /dev/null --max-time 15 -X POST "$base/$slug/mcp" \
    -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
    --data '{"jsonrpc":"2.0","id":1,"method":"ping"}' || true)"
  code="$(awk 'NR==1{print $2}' <<<"$headers")"
  challenge="$(grep -i '^www-authenticate:' <<<"$headers" || true)"
  if [ "$code" = "401" ] && grep -q "resource_metadata=\"$base/.well-known/oauth-protected-resource/$slug/mcp\"" <<<"$challenge"; then
    pass "$slug: 401 without a token"
  else
    fail "$slug: expected 401 with its own resource_metadata, got ${code:-no answer} ${challenge}"
  fi

  resource="$(curl -sS --max-time 15 "$base/.well-known/oauth-protected-resource/$slug/mcp" | jq -r '.resource' 2>/dev/null || true)"
  [ "$resource" = "$base/$slug/mcp" ] && pass "$slug: protected resource metadata" ||
    fail "$slug: protected resource metadata names '${resource}'"
done

if [ "$failures" -gt 0 ]; then
  echo "$failures smoke check(s) failed" >&2
  exit 1
fi
echo "all smoke checks passed (${#slugs[@]} servers)"
