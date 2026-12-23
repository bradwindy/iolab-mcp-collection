import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { __setAccessJwksResolverForTesting } from "@iolab/mcp-kit/access";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";

// Collapsed from seven per-server suites (nz-govt-mcp, nz-culture-mcp, ...) that differed only by
// ORIGIN — see docs/SETUP.md and the gateway plan's Part 4. All 8 servers now share one
// authorization server at this one origin.
const ORIGIN = "https://mcp.example.com";
const ACCESS_TEAM_DOMAIN = "test-team.cloudflareaccess.com";
const ACCESS_AUD = "test-aud-tag";
const ACCESS_EMAIL = "operator@example.com";

/** Resource URL for a registered server path, e.g. resourceFor("nz-govt") -> ORIGIN + "/nz-govt/mcp". */
function resourceFor(slug: string): string {
  return `${ORIGIN}/${slug}/mcp`;
}

interface AuthorizationServerMetadata {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  code_challenge_methods_supported: string[];
}

interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers?: string[];
}

interface RegisteredClient {
  client_id: string;
  redirect_uris: string[];
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

async function base64UrlSha256(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Reads the client redirect URL (code + state) from POST /authorize's 200 hand-off page. */
async function extractRedirectUrl(response: Response): Promise<URL> {
  expect(response.status).toBe(200);
  const html = await response.text();
  const href = /<a id="continue" href="([^"]+)"/.exec(html)?.[1];
  if (!href) throw new Error("hand-off page missing continue link");
  return new URL(href.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
}

function extractCsrfToken(response: Response): string {
  const setCookie = response.headers.get("set-cookie") ?? "";
  const match = /__Host-OAUTH_CSRF=([^;]+)/.exec(setCookie);
  if (!match?.[1]) throw new Error("consent page response missing the CSRF cookie");
  return match[1];
}

async function registerClient(body: Record<string, unknown> = {}): Promise<RegisteredClient> {
  const response = await exports.default.fetch(
    new Request(`${ORIGIN}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: ["https://client.example.com/callback"],
        token_endpoint_auth_method: "none",
        ...body,
      }),
    }),
  );
  expect(response.status).toBe(201);
  return (await response.json()) as RegisteredClient;
}

/**
 * Runs a full DCR + PKCE + consent-approval authorization flow for `resource` (a full
 * `${ORIGIN}/{slug}/mcp` URL, or `undefined`/`null` to omit the parameter — used by the
 * enforcement-rejection tests below) against a given `client`, and returns the resulting access
 * token. Asserts nothing beyond what's needed to get the token — callers assert on top of it.
 */
async function authorizeAndGetToken(
  signAccessJwt: (claims?: Record<string, unknown>) => Promise<string>,
  client: RegisteredClient,
  resource: string,
): Promise<string> {
  const tokenBody = await authorizeAndGetTokenResponse(signAccessJwt, client, resource);
  return tokenBody.access_token as string;
}

/** As `authorizeAndGetToken`, but returns the whole `/token` response body. */
async function authorizeAndGetTokenResponse(
  signAccessJwt: (claims?: Record<string, unknown>) => Promise<string>,
  client: RegisteredClient,
  resource: string,
): Promise<TokenResponse> {
  const [redirectUri] = client.redirect_uris;
  if (!redirectUri) throw new Error("registration response missing redirect_uris");

  const codeVerifier = `verifier-${crypto.randomUUID()}`;
  const codeChallenge = await base64UrlSha256(codeVerifier);

  const accessJwt = await signAccessJwt();
  const authorizeUrl = new URL(`${ORIGIN}/authorize`);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", client.client_id);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("state", crypto.randomUUID());
  authorizeUrl.searchParams.set("code_challenge", codeChallenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("resource", resource);

  const consentResponse = await exports.default.fetch(
    new Request(authorizeUrl, { headers: { "Cf-Access-Jwt-Assertion": accessJwt } }),
  );
  expect(consentResponse.status).toBe(200);
  const csrfToken = extractCsrfToken(consentResponse);

  const approveBody = new URLSearchParams(authorizeUrl.searchParams);
  approveBody.set("csrf_token", csrfToken);
  const authorizeResponse = await exports.default.fetch(
    new Request(`${ORIGIN}/authorize`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "Cf-Access-Jwt-Assertion": accessJwt,
        Cookie: `__Host-OAUTH_CSRF=${csrfToken}`,
      },
      body: approveBody,
      redirect: "manual",
    }),
  );
  const redirectUrl = await extractRedirectUrl(authorizeResponse);
  const code = redirectUrl.searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenResponse = await exports.default.fetch(
    new Request(`${ORIGIN}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code as string,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: codeVerifier,
      }),
    }),
  );
  expect(tokenResponse.status).toBe(200);
  const tokenBody = (await tokenResponse.json()) as TokenResponse;
  expect(tokenBody.access_token).toBeTruthy();
  return tokenBody;
}

async function initializeMcp(slug: string, token: string): Promise<Response> {
  return exports.default.fetch(
    new Request(`${ORIGIN}/${slug}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test-client", version: "0.0.0" },
        },
      }),
    }),
  );
}

describe("OAuth (buildMultiServerOAuthWorker)", () => {
  let signAccessJwt: (claims?: Record<string, unknown>) => Promise<string>;

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
    const publicJwk = await exportJWK(publicKey);
    const jwks = createLocalJWKSet({ keys: [{ ...publicJwk, kid: "test-key", alg: "RS256", use: "sig" }] });
    __setAccessJwksResolverForTesting(() => jwks);

    signAccessJwt = (claims = {}) =>
      new SignJWT({ email: ACCESS_EMAIL, ...claims })
        .setProtectedHeader({ alg: "RS256", kid: "test-key" })
        .setIssuedAt()
        .setIssuer(`https://${ACCESS_TEAM_DOMAIN}`)
        .setAudience(ACCESS_AUD)
        .setExpirationTime("5m")
        .sign(privateKey);
  });

  afterAll(() => {
    __setAccessJwksResolverForTesting(undefined);
  });

  it("returns 401 with a resource_metadata WWW-Authenticate challenge for an unauthenticated /nz-govt/mcp request", async () => {
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}/nz-govt/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate");
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/nz-govt/mcp"`);
  });

  it("serves RFC 8414 authorization server metadata (shared, at the hostname root) advertising S256-only PKCE", async () => {
    const response = await exports.default.fetch(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`));
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as AuthorizationServerMetadata;
    expect(metadata.authorization_endpoint).toBe(`${ORIGIN}/authorize`);
    expect(metadata.token_endpoint).toBe(`${ORIGIN}/token`);
    expect(metadata.registration_endpoint).toBe(`${ORIGIN}/register`);
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("serves RFC 9728 protected resource metadata per path, not shared across servers", async () => {
    const govtMeta = (await (
      await exports.default.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/nz-govt/mcp`))
    ).json()) as ProtectedResourceMetadata;
    expect(govtMeta.resource).toBe(resourceFor("nz-govt"));

    const geoMeta = (await (
      await exports.default.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/nz-geo/mcp`))
    ).json()) as ProtectedResourceMetadata;
    expect(geoMeta.resource).toBe(resourceFor("nz-geo"));

    expect(govtMeta.resource).not.toBe(geoMeta.resource);
  });

  it("rejects /authorize with no Access JWT, including a diagnostic reference", async () => {
    const response = await exports.default.fetch(
      new Request(
        `${ORIGIN}/authorize?response_type=code&client_id=x&redirect_uri=https://client.example.com/cb&resource=${encodeURIComponent(resourceFor("nz-govt"))}`,
      ),
    );
    expect(response.status).toBe(403);
    expect(await response.text()).toMatch(/\(ref: [0-9a-f-]+\)/);
  });

  it("rejects /authorize with an Access JWT for the wrong email", async () => {
    const wrongEmailJwt = await signAccessJwt({ email: "someone-else@example.com" });
    const response = await exports.default.fetch(
      new Request(
        `${ORIGIN}/authorize?response_type=code&client_id=x&redirect_uri=https://client.example.com/cb&resource=${encodeURIComponent(resourceFor("nz-govt"))}`,
        { headers: { "Cf-Access-Jwt-Assertion": wrongEmailJwt } },
      ),
    );
    expect(response.status).toBe(403);
  });

  it("renders a consent page for GET /authorize, escaping an attacker-controlled client name, with a diagnostic reference and nonce-scoped CSP", async () => {
    const client = await registerClient({ client_name: "<script>alert(1)</script>" });
    const [redirectUri] = client.redirect_uris;
    if (!redirectUri) throw new Error("registration response missing redirect_uris");

    const accessJwt = await signAccessJwt();
    const authorizeUrl = new URL(`${ORIGIN}/authorize`);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", client.client_id);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("state", "consent-state");
    authorizeUrl.searchParams.set("code_challenge", await base64UrlSha256("consent-page-verifier-1234567890"));
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("resource", resourceFor("nz-govt"));

    const consentResponse = await exports.default.fetch(
      new Request(authorizeUrl, { headers: { "Cf-Access-Jwt-Assertion": accessJwt } }),
    );
    expect(consentResponse.status).toBe(200);
    expect(consentResponse.headers.get("cache-control")).toBe("no-store");
    const html = await consentResponse.text();
    expect(html).toContain(client.client_id);
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(extractCsrfToken(consentResponse)).toBeTruthy();

    const csp = consentResponse.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/script-src 'nonce-[0-9a-f-]+'/);
    const visibleRefMatch = /Reference: <code>([0-9a-f]+)<\/code>/.exec(html);
    expect(visibleRefMatch?.[1]).toBeTruthy();
    expect(html).toContain(`<input type="hidden" name="flow_ref" value="${visibleRefMatch?.[1]}" />`);

    expect(/form-action ([^;]+);/.exec(csp)?.[1]).toBe("'self'");
  });

  it("includes a diagnostic reference on the consent page (visible text, hidden field, and CSP nonce script)", async () => {
    const client = await registerClient({});
    const [redirectUri] = client.redirect_uris;
    if (!redirectUri) throw new Error("registration response missing redirect_uris");

    const accessJwt = await signAccessJwt();
    const authorizeUrl = new URL(`${ORIGIN}/authorize`);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", client.client_id);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("state", "ref-state");
    authorizeUrl.searchParams.set("code_challenge", await base64UrlSha256("ref-test-verifier-1234567890"));
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("resource", resourceFor("nz-govt"));

    const consentResponse = await exports.default.fetch(
      new Request(authorizeUrl, { headers: { "Cf-Access-Jwt-Assertion": accessJwt } }),
    );
    expect(consentResponse.status).toBe(200);
    const csp = consentResponse.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/script-src 'nonce-[0-9a-f-]+'/);
    expect(csp).not.toContain("script-src 'none'");

    const html = await consentResponse.text();
    // Visible reference text a human can read/report, and the matching hidden field the browser
    // will actually submit — both must carry the same value for GET/POST log correlation to work.
    const visibleRefMatch = /Reference: <code>([0-9a-f]+)<\/code>/.exec(html);
    expect(visibleRefMatch?.[1]).toBeTruthy();
    expect(html).toContain(`<input type="hidden" name="flow_ref" value="${visibleRefMatch?.[1]}" />`);
    expect(html).toContain(`data-ref="${visibleRefMatch?.[1]}"`);
    // The inline diagnostic script is present and nonce-scoped (not blocked by the CSP above).
    expect(html).toContain("[oauth-consent] page loaded");
  });

  it("answers an approved POST /authorize with a same-origin hand-off page, not a cross-origin 302 (regression: Chrome/Safari check form-action against every redirect hop after a form submit, so a client callback that redirects again, like Cursor's, hung the consent page on 'Submitting…')", async () => {
    const client = await registerClient({});
    const [redirectUri] = client.redirect_uris;
    if (!redirectUri) throw new Error("registration response missing redirect_uris");

    const accessJwt = await signAccessJwt();
    const authorizeUrl = new URL(`${ORIGIN}/authorize`);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", client.client_id);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("state", "hand-off-state");
    authorizeUrl.searchParams.set("code_challenge", await base64UrlSha256("hand-off-test-verifier-1234567890"));
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("resource", resourceFor("nz-govt"));

    const consentResponse = await exports.default.fetch(
      new Request(authorizeUrl, { headers: { "Cf-Access-Jwt-Assertion": accessJwt } }),
    );
    expect(consentResponse.status).toBe(200);
    const consentCsp = consentResponse.headers.get("content-security-policy") ?? "";
    expect(/form-action ([^;]+);/.exec(consentCsp)?.[1]).toBe("'self'");

    const csrfToken = extractCsrfToken(consentResponse);
    const approveBody = new URLSearchParams(authorizeUrl.searchParams);
    approveBody.set("csrf_token", csrfToken);
    const approveResponse = await exports.default.fetch(
      new Request(`${ORIGIN}/authorize`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "Cf-Access-Jwt-Assertion": accessJwt,
          Cookie: `__Host-OAUTH_CSRF=${csrfToken}`,
        },
        body: approveBody,
        redirect: "manual",
      }),
    );
    expect(approveResponse.headers.get("location")).toBeNull();
    expect(approveResponse.headers.get("referrer-policy")).toBe("no-referrer");
    expect(approveResponse.headers.get("cache-control")).toBe("no-store");
    expect(approveResponse.headers.get("set-cookie")).toContain("Max-Age=0");
    const handOffCsp = approveResponse.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'nonce-([0-9a-f-]+)'/.exec(handOffCsp)?.[1];
    expect(nonce).toBeTruthy();

    const html = await approveResponse.clone().text();
    expect(html).toContain('<meta http-equiv="refresh" content="0;url=');
    expect(html).toContain(`<script nonce="${nonce}">`);
    const redirectUrl = await extractRedirectUrl(approveResponse);
    expect(`${redirectUrl.origin}${redirectUrl.pathname}`).toBe(redirectUri);
    expect(redirectUrl.searchParams.get("code")).toBeTruthy();
    expect(redirectUrl.searchParams.get("state")).toBe("hand-off-state");
  });

  it("doesn't let a crafted csrf_token query param shadow the real one on the consent page", async () => {
    const client = await registerClient();
    const [redirectUri] = client.redirect_uris;
    if (!redirectUri) throw new Error("registration response missing redirect_uris");

    const accessJwt = await signAccessJwt();
    const authorizeUrl = new URL(`${ORIGIN}/authorize`);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", client.client_id);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("state", "shadow-state");
    authorizeUrl.searchParams.set("code_challenge", await base64UrlSha256("shadow-test-verifier-1234567890"));
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("resource", resourceFor("nz-govt"));
    authorizeUrl.searchParams.set("csrf_token", "attacker-supplied-value");

    const consentResponse = await exports.default.fetch(
      new Request(authorizeUrl, { headers: { "Cf-Access-Jwt-Assertion": accessJwt } }),
    );
    expect(consentResponse.status).toBe(200);
    const html = await consentResponse.text();
    expect(html).not.toContain("attacker-supplied-value");
    expect(html.match(/name="csrf_token"/g)).toHaveLength(1);
    expect(html).toContain(`value="${extractCsrfToken(consentResponse)}"`);
  });

  it("rejects POST /authorize with a missing or mismatched CSRF token, including a diagnostic reference", async () => {
    const accessJwt = await signAccessJwt();
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}/authorize`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "Cf-Access-Jwt-Assertion": accessJwt },
        body: new URLSearchParams({
          response_type: "code",
          client_id: "does-not-matter",
          redirect_uri: "https://client.example.com/callback",
          resource: resourceFor("nz-govt"),
          csrf_token: "attacker-guessed-token",
        }),
      }),
    );
    expect(response.status).toBe(403);
    expect(await response.text()).toMatch(/\(ref: [0-9a-f-]+\)/);
  });

  it("ignores a malformed client-supplied flow_ref instead of reflecting it verbatim into the response", async () => {
    const accessJwt = await signAccessJwt();
    const maliciousRef = "not-a-real-ref\ninjected log line";
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}/authorize`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "Cf-Access-Jwt-Assertion": accessJwt },
        body: new URLSearchParams({
          response_type: "code",
          client_id: "does-not-matter",
          redirect_uri: "https://client.example.com/callback",
          resource: resourceFor("nz-govt"),
          csrf_token: "attacker-guessed-token",
          flow_ref: maliciousRef,
        }),
      }),
    );
    expect(response.status).toBe(403);
    const body = await response.text();
    expect(body).not.toContain(maliciousRef);
    expect(body).toMatch(/\(ref: [0-9a-f]{8}\)/);
  });

  it("rejects POST /authorize when the CSRF cookie is present but doesn't match the form token", async () => {
    const accessJwt = await signAccessJwt();
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}/authorize`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "Cf-Access-Jwt-Assertion": accessJwt,
          Cookie: "__Host-OAUTH_CSRF=cookie-value-that-does-not-match",
        },
        body: new URLSearchParams({
          response_type: "code",
          client_id: "does-not-matter",
          redirect_uri: "https://client.example.com/callback",
          resource: resourceFor("nz-govt"),
          csrf_token: "a-different-value-the-attacker-guessed",
        }),
      }),
    );
    expect(response.status).toBe(403);
  });

  it("rejects POST /authorize with no Access JWT", async () => {
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}/authorize`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          response_type: "code",
          client_id: "does-not-matter",
          redirect_uri: "https://client.example.com/callback",
          resource: resourceFor("nz-govt"),
          csrf_token: "irrelevant-since-identity-is-checked-first",
        }),
      }),
    );
    expect(response.status).toBe(403);
  });

  it("rejects GET /authorize for an unregistered client_id", async () => {
    const accessJwt = await signAccessJwt();
    const response = await exports.default.fetch(
      new Request(
        `${ORIGIN}/authorize?response_type=code&client_id=does-not-exist&redirect_uri=https://client.example.com/cb&resource=${encodeURIComponent(resourceFor("nz-govt"))}`,
        { headers: { "Cf-Access-Jwt-Assertion": accessJwt } },
      ),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toMatch(/\(ref: [0-9a-f-]+\)/);
  });

  it("completes the authorization flow end-to-end via the consent page, and the resulting token calls /nz-govt/mcp", async () => {
    const client = await registerClient();
    const token = await authorizeAndGetToken(signAccessJwt, client, resourceFor("nz-govt"));

    const mcpResponse = await initializeMcp("nz-govt", token);
    expect(mcpResponse.status).toBe(200);
  });

  // Each refresh writes two OAUTH_KV keys, and the free plan allows 1,000 KV writes a day for the
  // whole account. With the library's 1-hour default, a few claude.ai connectors used ~260 a day.
  it("issues day-long access tokens from both the code and the refresh grant, and the refreshed token works", async () => {
    const DAY_SECONDS = 86_400;
    const client = await registerClient();
    const first = await authorizeAndGetTokenResponse(signAccessJwt, client, resourceFor("nz-govt"));
    expect(first.expires_in).toBe(DAY_SECONDS);
    expect(first.refresh_token).toBeTruthy();

    const refreshResponse = await exports.default.fetch(
      new Request(`${ORIGIN}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: first.refresh_token as string,
          client_id: client.client_id,
        }),
      }),
    );
    expect(refreshResponse.status).toBe(200);
    const refreshed = (await refreshResponse.json()) as TokenResponse;
    expect(refreshed.expires_in).toBe(DAY_SECONDS);
    expect(refreshed.access_token).toBeTruthy();
    expect(refreshed.access_token).not.toBe(first.access_token);

    expect((await initializeMcp("nz-govt", refreshed.access_token as string)).status).toBe(200);
  });

  // The operator wants connectors to stay signed in. The library default was a fixed 30 days per
  // sign-in, so every connector signed out monthly, and 90 days per registered client.
  describe("sign-in lifetime", () => {
    const TEN_YEARS_SECONDS = 10 * 365 * 24 * 60 * 60;
    const nowSeconds = () => Math.floor(Date.now() / 1000);
    const kv = () => (env as unknown as { OAUTH_KV: KVNamespace }).OAUTH_KV;

    /** `grant:{userId}:{grantId}` from a `{userId}:{grantId}:{secret}` token. */
    function grantKeyOf(refreshToken: string): string {
      const [userId, grantId] = refreshToken.split(":");
      return `grant:${userId}:${grantId}`;
    }

    async function refresh(client: RegisteredClient, refreshToken: string): Promise<Response> {
      return exports.default.fetch(
        new Request(`${ORIGIN}/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: client.client_id }),
        }),
      );
    }

    it("gives a new sign-in and its client about ten years, not 30 and 90 days", async () => {
      const client = await registerClient();
      const tokens = await authorizeAndGetTokenResponse(signAccessJwt, client, resourceFor("nz-govt"));
      const grant = await kv().get<{ expiresAt?: number }>(grantKeyOf(tokens.refresh_token as string), "json");
      expect(grant?.expiresAt).toBeGreaterThan(nowSeconds() + TEN_YEARS_SECONDS - 120);

      const record = await kv().get<{ registrationExpiresAt?: number }>(`client:${client.client_id}`, "json");
      expect(record?.registrationExpiresAt).toBeGreaterThan(nowSeconds() + TEN_YEARS_SECONDS - 120);
    });

    it("carries a sign-in stamped with a near expiry (like those made before this change) about ten years out on refresh", async () => {
      const client = await registerClient();
      const tokens = await authorizeAndGetTokenResponse(signAccessJwt, client, resourceFor("nz-govt"));
      const key = grantKeyOf(tokens.refresh_token as string);
      const grant = (await kv().get<Record<string, unknown>>(key, "json"))!;
      const soon = nowSeconds() + 2 * 24 * 60 * 60;
      await kv().put(key, JSON.stringify({ ...grant, expiresAt: soon }), { expiration: soon });

      const response = await refresh(client, tokens.refresh_token as string);
      expect(response.status).toBe(200);
      const refreshed = (await response.json()) as TokenResponse;
      expect(refreshed.expires_in).toBe(86_400);

      const after = await kv().get<{ expiresAt?: number }>(key, "json");
      expect(after?.expiresAt).toBeGreaterThan(nowSeconds() + TEN_YEARS_SECONDS - 120);
      expect((await initializeMcp("nz-govt", refreshed.access_token as string)).status).toBe(200);
    });

    it("renews a client registration stamped with the old 90-day lifetime on its next token request", async () => {
      const client = await registerClient();
      const tokens = await authorizeAndGetTokenResponse(signAccessJwt, client, resourceFor("nz-govt"));
      const key = `client:${client.client_id}`;
      const record = (await kv().get<Record<string, unknown>>(key, "json"))!;
      const oldExpiry = nowSeconds() + 60 * 24 * 60 * 60;
      await kv().put(key, JSON.stringify({ ...record, registrationExpiresAt: oldExpiry }), { expiration: oldExpiry });

      expect((await refresh(client, tokens.refresh_token as string)).status).toBe(200);
      const after = await kv().get<{ registrationExpiresAt?: number }>(key, "json");
      expect(after?.registrationExpiresAt).toBeGreaterThan(nowSeconds() + TEN_YEARS_SECONDS - 120);
    });
  });

  it("PKCE: a mismatched verifier is rejected without consuming the code, and the matching verifier still redeems it afterwards", async () => {
    const client = await registerClient();
    const [redirectUri] = client.redirect_uris;
    if (!redirectUri) throw new Error("registration response missing redirect_uris");

    const codeVerifier = "pkce-regression-verifier-1234567890";
    const codeChallenge = await base64UrlSha256(codeVerifier);
    const accessJwt = await signAccessJwt();
    const authorizeUrl = new URL(`${ORIGIN}/authorize`);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", client.client_id);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("state", "pkce-state");
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("resource", resourceFor("nz-govt"));

    const consentResponse = await exports.default.fetch(
      new Request(authorizeUrl, { headers: { "Cf-Access-Jwt-Assertion": accessJwt } }),
    );
    const csrfToken = extractCsrfToken(consentResponse);
    const approveBody = new URLSearchParams(authorizeUrl.searchParams);
    approveBody.set("csrf_token", csrfToken);
    const authorizeResponse = await exports.default.fetch(
      new Request(`${ORIGIN}/authorize`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "Cf-Access-Jwt-Assertion": accessJwt,
          Cookie: `__Host-OAUTH_CSRF=${csrfToken}`,
        },
        body: approveBody,
        redirect: "manual",
      }),
    );
    const code = (await extractRedirectUrl(authorizeResponse)).searchParams.get("code");

    const wrongVerifierResponse = await exports.default.fetch(
      new Request(`${ORIGIN}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: code as string,
          redirect_uri: redirectUri,
          client_id: client.client_id,
          code_verifier: "totally-different-verifier-that-does-not-match-1234567890",
        }),
      }),
    );
    expect(wrongVerifierResponse.status).toBe(400);

    const tokenResponse = await exports.default.fetch(
      new Request(`${ORIGIN}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: code as string,
          redirect_uri: redirectUri,
          client_id: client.client_id,
          code_verifier: codeVerifier,
        }),
      }),
    );
    expect(tokenResponse.status).toBe(200);
  });
});

describe("path routing", () => {
  // Tool prefixes don't always match the slug verbatim — nz-environment-mcp abbreviates to
  // nz_env_*, so this is an explicit table rather than derived from the slug string.
  const REGISTERED_SERVERS: Array<[slug: string, toolPrefix: string]> = [
    ["ia", "ia_"],
    ["nz-culture", "nz_culture_"],
    ["nz-environment", "nz_env_"],
    ["nz-geo", "nz_geo_"],
    ["nz-govt", "nz_govt_"],
    ["nz-markets", "nz_markets_"],
    ["nz-stats", "nz_stats_"],
    ["nz-transport", "nz_transport_"],
    ["wikimedia", "wikimedia_"],
  ];

  it.each(REGISTERED_SERVERS)("routes /%s/mcp and its tools/list returns only that server's tools", async (slug, toolPrefix) => {
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}/${slug}/mcp`, {
        method: "POST",
        headers: {
          authorization: "Bearer test-shared-token",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test-client", version: "0.0.0" },
          },
        }),
      }),
    );
    expect(response.status).toBe(200);
    // Stateless serving: no session is created, so there is no session id to send back.
    expect(response.headers.get("mcp-session-id")).toBeNull();

    // A client that still holds a session id from the old Durable Object sessions keeps working.
    const toolsResponse = await exports.default.fetch(
      new Request(`${ORIGIN}/${slug}/mcp`, {
        method: "POST",
        headers: {
          authorization: "Bearer test-shared-token",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-session-id": "an-old-durable-object-session",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      }),
    );
    expect(toolsResponse.status).toBe(200);
    const body = await toolsResponse.text();
    // Every tool name in this server's namespace starts with its own tool prefix — a leak from a
    // different server's tools would show up as a tool name not matching this prefix.
    const toolNameMatches = [...body.matchAll(/"name":"([a-z0-9_]+)"/g)].map((m) => m[1]);
    expect(toolNameMatches.length).toBeGreaterThan(0);
    for (const name of toolNameMatches) {
      expect(name?.startsWith(toolPrefix)).toBe(true);
    }
  });

  it("answers GET and DELETE with 405, since stateless serving has no session or SSE stream", async () => {
    for (const method of ["GET", "DELETE"]) {
      const response = await exports.default.fetch(
        new Request(`${ORIGIN}/nz-govt/mcp`, {
          method,
          headers: { authorization: "Bearer test-shared-token", accept: "text/event-stream" },
        }),
      );
      expect(response.status, method).toBe(405);
    }
  });

  it("404s an unregistered slug", async () => {
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}/does-not-exist/mcp`, {
        method: "POST",
        headers: { authorization: "Bearer test-shared-token", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );
    // Not a registered MCP path or an authorization-server route: falls through to the portal's
    // Hono app, whose own notFound handler renders a 404.
    expect(response.status).toBe(404);
  });

  // workers-oauth-provider 1.x refuses a non-https issuer, so plain http on the real hostname must be
  // redirected before the OAuth roles are built, not crash with a 500.
  it("redirects plain http to https instead of failing", async () => {
    for (const path of ["/", "/.well-known/oauth-authorization-server", "/nz-govt/mcp"]) {
      const response = await exports.default.fetch(new Request(`http://mcp.example.com${path}`, { redirect: "manual" }));
      expect(response.status).toBe(308);
      expect(response.headers.get("location")).toBe(`https://mcp.example.com${path}`);
    }
  });

  it("redirects plain http even when it carries the shared token", async () => {
    const response = await exports.default.fetch(
      new Request("http://mcp.example.com/nz-govt/mcp", {
        method: "POST",
        headers: { authorization: "Bearer test-shared-token", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        redirect: "manual",
      }),
    );
    expect(response.status).toBe(308);
  });

  it("serves OAuth over plain http on loopback, for wrangler dev", async () => {
    const response = await exports.default.fetch(new Request("http://localhost:8787/nz-govt/mcp"));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost:8787/.well-known/oauth-protected-resource/nz-govt/mcp"',
    );
  });
});
