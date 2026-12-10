import {
  CACHE_TTL,
  cached,
  cacheStore,
  fetchWithBackoff,
  rateLimitHint,
  UpstreamHttpError,
  upstreamError,
  type RetryOptions,
  type ToolTextResult,
} from "@iolab/mcp-kit";
import { iaFetch, USER_AGENT } from "./http.js";

const CDX_URL = "https://web.archive.org/cdx/search/cdx";
export const SOURCE = "Wayback Machine";

const COOLDOWN_KEY = "ia:wayback:cooldown-until";
/** Used when a 429 carries no usable Retry-After. 60s (Workers KV's old TTL floor) stays the lower bound. */
const DEFAULT_COOLDOWN_SECONDS = 300;
const MAX_COOLDOWN_SECONDS = 3600;
const MAX_PROXY_REDIRECTS = 5;
/** 429 is never retried — see `waybackFetch`. */
const RETRY_5XX_ONLY: RetryOptions = { retryOn: (res) => !res || res.status >= 500 };

function retryAfterSeconds(response: Response): number {
  const seconds = Number(response.headers.get("retry-after"));
  const value = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : DEFAULT_COOLDOWN_SECONDS;
  return Math.min(Math.max(value, 60), MAX_COOLDOWN_SECONDS);
}

/**
 * Every web.archive.org request goes through here, never `iaFetch` directly. Internet Archive
 * staff have stated the CDX API allows an average of 60 requests/minute, and that a client which
 * keeps sending requests after a 429 for over a minute gets its IP blocked for an hour (doubling
 * on repeat). Our egress is a shared Cloudflare IP, so the old behaviour — retrying every 429
 * three times, then every agent retrying the tool on top — was the worst possible response. So:
 *
 * - 429 is never retried here (5xx and network errors still are, for the CDX 503s seen live).
 * - The first 429 records a cooldown in the edge cache (per Cloudflare location, see `edgeCache`
 *   in @iolab/mcp-kit), and every Wayback call during it fails
 *   fast with a synthetic 429 instead of touching upstream at all. This is a best-effort brake:
 *   other locations don't see it, and the cache may evict it early. The hard limit on the shared
 *   home IP is the proxy's own 1 r/s `limit_req` (bradwindy/synology-docker `wayback-proxy/`),
 *   which holds globally. It moved off KV so per-call caching can never spend KV's account-wide
 *   daily write quota (see `edgeCache`).
 *
 * When `WAYBACK_PROXY_URL` and `WAYBACK_PROXY_KEY` are both set, requests go through the home
 * proxy instead (see `viaProxy`), so they leave from a non-Cloudflare IP. Unset, they go direct.
 */
export async function waybackFetch(env: Env, url: string | URL, init: RequestInit = {}): Promise<Response> {
  const cooldown = cacheStore(env.MCP_CACHE);
  const until = Number(await cooldown.get(COOLDOWN_KEY).catch(() => null));
  const remainingSeconds = Math.ceil((until - Date.now()) / 1000);
  if (Number.isFinite(until) && remainingSeconds > 0) {
    throw new UpstreamHttpError(
      SOURCE,
      new Response(null, {
        status: 429,
        statusText: "Too Many Requests (cooling down, request not sent)",
        headers: { "retry-after": String(remainingSeconds) },
      }),
    );
  }

  const response =
    env.WAYBACK_PROXY_URL && env.WAYBACK_PROXY_KEY
      ? await viaProxy(env.WAYBACK_PROXY_URL, env.WAYBACK_PROXY_KEY, new URL(url), init)
      : await iaFetch(env, url, init, RETRY_5XX_ONLY);
  // Only Wayback (or the proxy, whose responses carry a web.archive.org url) may start the
  // server-wide cooldown. A 429 from any other host a redirect reached must not lock every client out.
  if (response.status === 429 && (!response.url || new URL(response.url).host === "web.archive.org")) {
    const seconds = retryAfterSeconds(response);
    await cooldown.put(COOLDOWN_KEY, String(Date.now() + seconds * 1000), { expirationTtl: seconds }).catch(() => undefined);
  }
  return response;
}

/**
 * Fetches a web.archive.org URL through the home proxy (synology-docker repo, `wayback-proxy/`):
 * same path and query, on the proxy's host, with the `X-Wayback-Key` header. The proxy rewrites
 * Wayback's redirect `Location`s to relative paths, so redirects are followed here by hand,
 * re-sending the key on each hop. The returned Response's `url` is the web.archive.org
 * equivalent of the final hop, so callers that read the capture timestamp from it (see
 * `fetchArchivedPage`) work unchanged. The optional archive.org S3 keys are not sent this way.
 *
 * The proxy's own 429s (`X-Wayback-Proxy: rate-limited`) land in the same cooldown as Wayback's.
 */
async function viaProxy(proxyUrl: string, key: string, url: URL, init: RequestInit): Promise<Response> {
  const proxy = new URL(proxyUrl);
  // Always proxy.origin + path, never new URL(path, proxy): a path starting with "//" would otherwise
  // be read as a network-path reference and send this request to whatever host follows it.
  const onProxy = (u: URL) => new URL(`${proxy.origin}${u.pathname}${u.search}`);
  let target = onProxy(url);
  const follow = init.redirect !== "manual";

  for (let hop = 0; ; hop++) {
    const headers = new Headers(init.headers);
    headers.set("User-Agent", USER_AGENT);
    // The key is for the proxy only. Every hop stays on the proxy's origin (see below), and this
    // check keeps it that way should that ever change.
    if (target.origin === proxy.origin) headers.set("X-Wayback-Key", key);
    else headers.delete("X-Wayback-Key");
    const response = await fetchWithBackoff(target, { ...init, headers, redirect: "manual" }, RETRY_5XX_ONLY);

    const location = response.headers.get("location");
    if (follow && location && response.status >= 300 && response.status < 400 && hop < MAX_PROXY_REDIRECTS) {
      await response.body?.cancel();
      const next = new URL(location, target);
      // Belt and braces: should the proxy ever pass an absolute Wayback Location through,
      // keep the next hop on the proxy rather than going direct. Anything else (a Location naming
      // some other host) is not followed at all: the Worker never fetches a host the proxy and the
      // archive did not vouch for, and the caller gets the redirect response instead.
      // nginx turns the proxy's relative Locations into absolute ones on its own listener
      // (http://<proxy host>:8080/...), so the proxy is matched by hostname and every hop is put
      // back on the proxy's own https origin. The key never travels over that http:// form.
      if (next.hostname === proxy.hostname || next.host === "web.archive.org") {
        target = onProxy(next);
        continue;
      }
    }

    Object.defineProperty(response, "url", { value: `https://web.archive.org${target.pathname}${target.search}` });
    return response;
  }
}

/**
 * `upstreamError` for Wayback failures: a 429 also points the agent at the two tools that can
 * still answer from other web archives (see clients/otherArchives.ts) while Wayback cools down.
 */
export function waybackError(error: UpstreamHttpError): ToolTextResult {
  if (error.response.status !== 429) return upstreamError(error.source, error.response);
  return upstreamError(
    error.source,
    error.response,
    `${rateLimitHint(error.response)} Meanwhile ia_wayback_read_page and ia_wayback_find_nearest_capture can still answer from other web archives.`,
  );
}

export type CdxCollapse = "none" | "hour" | "day" | "month" | "year" | "digest" | "urlkey";

/** Maps the tool-facing collapse granularity to CDX's own `collapse` parameter value. */
function collapseParam(collapse: CdxCollapse): string | null {
  switch (collapse) {
    case "none":
      return null;
    case "hour":
      return "timestamp:10";
    case "day":
      return "timestamp:8";
    case "month":
      return "timestamp:6";
    case "year":
      return "timestamp:4";
    case "digest":
      return "digest";
    case "urlkey":
      // One row per distinct URL — CDX's own field name, not a timestamp-truncation prefix like
      // the cases above. Confirmed live: returns the FIRST (earliest in range) row per urlkey, not
      // the most recent — see waybackListSiteUrls.ts, the one caller of this mode, for why that's
      // an acceptable tradeoff there.
      return "urlkey";
  }
}

export type CdxRow = {
  urlkey: string;
  timestamp: string;
  original: string;
  mimetype: string;
  statuscode: string;
  digest: string;
  length: string;
};

const CDX_FIELDS = ["urlkey", "timestamp", "original", "mimetype", "statuscode", "digest", "length"] as const;

/**
 * Low-level CDX Server API query (https://github.com/internetarchive/wayback/blob/master/wayback-cdx-server/README.md).
 * Confirmed live: returns a JSON array-of-arrays, first row is the header (matching CDX_FIELDS
 * exactly), never a wrapper object. `matchType=domain`/`prefix` + `collapse=urlkey` is how site
 * structure discovery works (verified live against iana.org). `rawLimit` is passed straight
 * through, including negative values — confirmed live that CDX treats a negative limit as "last N
 * rows" rather than "first N", which is what powers `find_nearest_capture`'s "closest capture
 * before" query (`to=<target>&limit=-1`) without fetching every capture up to that date.
 */
export async function queryCdxRaw(
  env: Env,
  params: {
    url: string;
    matchType?: "exact" | "prefix" | "host" | "domain" | undefined;
    from?: string | undefined;
    to?: string | undefined;
    statusFilter?: string | undefined;
    mimeFilter?: string | undefined;
    collapse?: CdxCollapse | undefined;
    rawLimit: number;
  },
): Promise<CdxRow[]> {
  const requestUrl = new URL(CDX_URL);
  requestUrl.searchParams.set("url", params.url);
  requestUrl.searchParams.set("output", "json");
  requestUrl.searchParams.set("fl", CDX_FIELDS.join(","));
  if (params.matchType) requestUrl.searchParams.set("matchType", params.matchType);
  if (params.from) requestUrl.searchParams.set("from", params.from);
  if (params.to) requestUrl.searchParams.set("to", params.to);
  // CDX supports multiple `filter` params (AND-ed together) — must `append`, not `set`, or a
  // second filter silently replaces the first instead of narrowing alongside it.
  if (params.statusFilter) requestUrl.searchParams.append("filter", `statuscode:${params.statusFilter}`);
  if (params.mimeFilter) requestUrl.searchParams.append("filter", `mimetype:${params.mimeFilter}`);
  const collapse = params.collapse ? collapseParam(params.collapse) : null;
  if (collapse) requestUrl.searchParams.set("collapse", collapse);
  requestUrl.searchParams.set("limit", String(params.rawLimit));

  // Cached because agents re-run the same lookup constantly (and find_nearest_capture/diff_captures
  // fan out several per call) — every repeat that skips upstream is quota left for a new query.
  // SLOW_MOVING, not METADATA: new captures do land, but half an hour stale is harmless here.
  const raw = await cached(env.MCP_CACHE, `ia:cdx:${requestUrl.toString()}`, CACHE_TTL.SLOW_MOVING, async () => {
    const response = await waybackFetch(env, requestUrl);
    if (!response.ok) throw new UpstreamHttpError(SOURCE, response);
    const body = (await response.text()).trim();
    return body ? (JSON.parse(body) as string[][]) : [];
  });

  const dataRows = raw.slice(1); // first row is the header
  return dataRows.map((row) => ({
    urlkey: row[0] ?? "",
    timestamp: row[1] ?? "",
    original: row[2] ?? "",
    mimetype: row[3] ?? "",
    statuscode: row[4] ?? "",
    digest: row[5] ?? "",
    length: row[6] ?? "",
  }));
}

/**
 * Offset/limit pagination over `queryCdxRaw` — fetches `offset + limit + 1` rows (the +1 is the
 * has-more probe) and slices client-side, since CDX has no native `offset`. CDX's default
 * ordering (by urlkey then timestamp) is deterministic, so this is stable across pages per this
 * repo's own pagination best practice.
 */
export async function queryCdx(
  env: Env,
  params: {
    url: string;
    matchType?: "exact" | "prefix" | "host" | "domain" | undefined;
    from?: string | undefined;
    to?: string | undefined;
    statusFilter?: string | undefined;
    mimeFilter?: string | undefined;
    collapse?: CdxCollapse | undefined;
    limit: number;
    offset: number;
  },
): Promise<{ rows: CdxRow[]; hasMore: boolean }> {
  const dataRows = await queryCdxRaw(env, { ...params, rawLimit: params.offset + params.limit + 1 });
  const rows = dataRows.slice(params.offset, params.offset + params.limit);
  const hasMore = dataRows.length > params.offset + params.limit;
  return { rows, hasMore };
}

/**
 * A Wayback timestamp (YYYY[MMDDhhmmss], any length from 4 to 14 digits) as an ISO 8601 instant.
 * A partial timestamp means the start of the period it names, the way Wayback reads one: "2020"
 * is 2020-01-01T00:00:00Z and "202006" is 2020-06-01T00:00:00Z (see `padCdxTimestamp`). Before
 * this, "2020" became "2020--T00:00:00Z" and the nearest-capture tool failed on year-only dates.
 */
export function cdxTimestampToIso(timestamp: string): string {
  const full = padCdxTimestamp(timestamp.slice(0, 14));
  const y = full.slice(0, 4);
  const mo = full.slice(4, 6);
  const d = full.slice(6, 8);
  const h = full.slice(8, 10);
  const mi = full.slice(10, 12);
  const s = full.slice(12, 14);
  return `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
}

/**
 * A partial Wayback timestamp padded to the full 14 digits of the start of its period ("2020" ->
 * "20200101000000"). Pass this, not the partial value, as a CDX `from`/`to` bound wherever the
 * same date is also compared as an instant: CDX pads a partial `to` *up* to the end of the period,
 * so `to=2020` would include captures from all of 2020.
 *
 * Each field is filled on its own, and a full 14-digit timestamp is checked the same way. A field cut after its first digit gets a 0 ("20201" is October,
 * "2020063" is June 30th), a missing month or day is 01, and the result is always a real date: a
 * month above 12 becomes 12, a day past the month's end becomes its last day, and an hour, minute or
 * second out of range becomes 23 or 59.
 */
export function padCdxTimestamp(timestamp: string): string {
  const field = (start: number, empty: string) => {
    const part = timestamp.slice(start, start + 2);
    return part.length === 0 ? empty : part.padEnd(2, "0");
  };
  const year = Number(timestamp.slice(0, 4));
  const month = Math.min(Math.max(Number(field(4, "01")), 1), 12);
  // setUTCFullYear, not Date.UTC, which reads years 0-99 as 1900-1999.
  const monthEnd = new Date(0);
  monthEnd.setUTCFullYear(year, month, 0);
  const lastDay = monthEnd.getUTCDate();
  const day = Math.min(Math.max(Number(field(6, "01")), 1), lastDay);
  const two = (n: number) => String(n).padStart(2, "0");
  const hour = Math.min(Number(field(8, "00")), 23);
  const minute = Math.min(Number(field(10, "00")), 59);
  const second = Math.min(Number(field(12, "00")), 59);
  return `${timestamp.slice(0, 4)}${two(month)}${two(day)}${two(hour)}${two(minute)}${two(second)}`;
}

export function archivedUrl(timestamp: string, original: string): string {
  return `https://web.archive.org/web/${timestamp}/${original}`;
}

export type ArchivedPage = {
  /** The capture timestamp actually served — see the docstring below for why this can differ from the requested one. */
  actualTimestamp: string;
  html: string;
  contentType: string;
};

/** Thrown when a caller-supplied page URL would resolve outside `/web/<timestamp>id_/` on web.archive.org. */
export class CapturePathEscapeError extends Error {}

/**
 * Builds `https://web.archive.org/web/<timestamp>id_/<url>` and refuses a `url` whose dot-segments
 * (`../`, `%2e%2e/`) would climb out of the capture path once the URL is normalised — fetch() resolves
 * those, so `../../save/https://example.org/` would otherwise hit Save Page Now (or any other
 * web.archive.org endpoint) with the operator's IA S3 credential, from a read-only tool.
 */
export function captureRequestUrl(url: string, timestamp: string): string {
  const prefix = `/web/${timestamp}id_/`;
  const requestUrl = `https://web.archive.org${prefix}${url}`;
  const parsed = new URL(requestUrl);
  if (parsed.host !== "web.archive.org" || !parsed.pathname.startsWith(prefix)) {
    throw new CapturePathEscapeError(
      `The url '${url}' is not a plain page URL: it resolves outside the Wayback capture path. Pass the original page's URL, e.g. https://example.org/page.`,
    );
  }
  return requestUrl;
}

/**
 * Fetches the raw, unrewritten HTML of a capture via the `id_` modifier. Confirmed live: this
 * always 302s to the nearest *actual* capture at or before the requested timestamp — e.g.
 * requesting `20200101000000` landed on `20191231234501`. The final redirected URL's timestamp is
 * what's returned as `actualTimestamp`; callers MUST report that, not the requested one, or an
 * agent could cite a date the content isn't actually from.
 */
export async function fetchArchivedPage(env: Env, url: string, timestamp: string): Promise<ArchivedPage> {
  const requestUrl = captureRequestUrl(url, timestamp);
  const response = await waybackFetch(env, requestUrl, { redirect: "follow" });
  if (!response.ok) throw new UpstreamHttpError(SOURCE, response);

  const finalUrl = response.url;
  const match = /\/web\/(\d{14})(?:id_)?\//.exec(finalUrl);
  const actualTimestamp = match?.[1] ?? timestamp;

  const html = await response.text();
  return { actualTimestamp, html, contentType: response.headers.get("content-type") ?? "text/html" };
}
