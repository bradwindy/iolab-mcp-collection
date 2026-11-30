import { fetchWithBackoff, toolError, upstreamError, UpstreamHttpError, type ToolTextResult } from "@iolab/mcp-kit";

const BASE_URL = "https://catalogue.data.govt.nz/api/3/action";
/** Path prefix on the home proxy that forwards to catalogue.data.govt.nz (synology-docker `wayback-proxy/`). */
const PROXY_PREFIX = "/__datagovt";

/**
 * The env fields this client reads. data.govt.nz sits behind Imperva bot protection, which answers
 * Cloudflare Worker egress with an HTTP 200 "Pardon Our Interruption" HTML challenge (seen in
 * Workers Logs, 2026-11-06) while a home IP gets normal JSON. When the home proxy is configured,
 * every CKAN call goes through it instead, the same way Wayback calls do (see ia-mcp's wayback.ts).
 */
export type DatagovtEnv = { WAYBACK_PROXY_URL?: string; WAYBACK_PROXY_KEY?: string };
const SOURCE = "data.govt.nz";
const USER_AGENT = "nz-mcp-collection/nz-govt-mcp (+https://github.com/bradwindy/nz-mcp-collection)";

/** Thrown by datastoreSearchSql's input guard — always a caller-actionable message. */
export class SqlValidationError extends Error {}

/**
 * Thrown when CKAN's action API responds 2xx but its own `{success: false}` envelope reports a
 * failure — a malformed SQL query, a resource that isn't datastore-enabled, an invalid filter,
 * etc. Distinct from UpstreamHttpError (a non-2xx HTTP status): there's no bad status to report
 * here, only CKAN's own error message. Every tool handler that calls into this client must catch
 * it alongside UpstreamHttpError — previously only UpstreamHttpError was caught, so this case
 * fell through as an unformatted, unlogged exception (confirmed as the cause of "server error on
 * every call" reports for search_datasets/get_dataset/query_open_data_sql/search_schools/
 * search_early_childhood_services, all five of which share this client).
 */
export class UpstreamActionError extends Error {
  constructor(
    public readonly source: string,
    public readonly action: string,
    public readonly ckanMessage: string,
  ) {
    super(`${source} action '${action}' failed: ${ckanMessage}`);
    this.name = "UpstreamActionError";
  }
}

/**
 * Thrown when the request to CKAN never produced a usable response at all: fetchWithBackoff
 * exhausted its retries on a network-level failure (DNS, TLS, connection reset, or the platform's
 * own subrequest timeout), or the response body wasn't valid JSON (a truncated response, or CKAN
 * serving an HTML error page instead of its usual envelope). Previously this was neither caught
 * nor logged anywhere in callAction — it just propagated as a bare, unlogged exception, which is
 * indistinguishable from a crash to both the caller and to Workers Logs. Every tool handler that
 * calls into this client must catch it alongside UpstreamHttpError and UpstreamActionError.
 */
export class UpstreamFetchError extends Error {
  constructor(
    public readonly source: string,
    public readonly action: string,
    cause: unknown,
  ) {
    super(`${source} action '${action}' could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "UpstreamFetchError";
  }
}

/**
 * Shared catch-block mapping for every tool handler built on this client (getDataset,
 * searchDatasets, searchSchools, searchEarlyChildhoodServices, queryOpenDataSql) — all five had an
 * identical `UpstreamHttpError`/`UpstreamActionError`/`UpstreamFetchError` chain, differing only in
 * the `actionErrorHint` text. Any error not one of this client's three throws (e.g. a tool's own
 * input-validation error) is rethrown, not swallowed — a caller must still check for those first.
 */
export function handleDatagovtError(error: unknown, actionErrorHint: string): ToolTextResult {
  if (error instanceof UpstreamHttpError) return upstreamError(error.source, error.response);
  if (error instanceof UpstreamActionError) return toolError(error.message, actionErrorHint);
  if (error instanceof UpstreamFetchError) {
    // Deliberately neutral: this error also covers a 200 response that wasn't valid JSON (see
    // shouldRetryCkanResponse above), which isn't a network failure — "retry" still applies to
    // both causes, but the wording shouldn't tell the caller it's specifically a connectivity issue.
    return toolError(
      error.message,
      "This may be a transient issue reaching data.govt.nz, or an unexpected response from it; retry in a moment.",
    );
  }
  throw error;
}

export type CkanResource = {
  id: string;
  name: string | null;
  format: string | null;
  url: string;
  datastore_active: boolean;
};

export type CkanPackage = {
  id: string;
  name: string;
  title: string;
  notes: string | null;
  organization: { name: string; title: string } | null;
  license_title: string | null;
  license_url: string | null;
  metadata_modified: string;
  num_resources: number;
  resources: CkanResource[];
  tags: Array<{ name: string }>;
};

type CkanResponse<T> = {
  success: boolean;
  result: T;
  error?: { message: string };
};

/**
 * CKAN's action API always responds `application/json` on a 2xx. Confirmed live: during a ~60s
 * window on data.govt.nz's own backend, `package_search` and `datastore_search_sql` returned HTTP
 * 200 with an HTML error/interstitial page instead — a failure mode fetchWithBackoff's default
 * retryOn doesn't catch, since it only inspects the status code. Treating "200 but not JSON" the
 * same as a 5xx lets the existing retry+backoff silently recover from short blips of exactly this
 * kind; a sustained outage still exhausts all attempts and surfaces as UpstreamFetchError below.
 */
function shouldRetryCkanResponse(response: Response | undefined, _error: unknown): boolean {
  if (!response) return true;
  if (response.status === 429 || response.status >= 500) return true;
  const contentType = response.headers.get("content-type") ?? "";
  return response.ok && !contentType.includes("application/json");
}

/** SHA-256 hex digest — keeps cache keys short (originally for Workers KV's 512-byte key limit; the cache is now the Workers Cache API). */
async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Deterministic, length-bounded cache key for a CKAN action + its params. Some inputs
 * (`datastore_search_sql`'s raw `sql`, `package_show`'s `id_or_slug`) have no repo-enforced upper
 * bound, so every key is hashed rather than only the ones known to be long today.
 */
export async function ckanCacheKey(action: string, params: Record<string, string>): Promise<string> {
  // URLSearchParams (not manual `key=value` joins) so a value containing '&' or '=' — e.g. a
  // `filters` value, which is itself JSON.stringify'd and can readily contain either — can't
  // serialize to the same string as a different (action, params) pair and alias its cached result.
  const sortedParams = new URLSearchParams(
    Object.keys(params)
      .sort()
      .map((key) => [key, params[key]] as [string, string]),
  ).toString();
  return `nz-govt:datagovt:${action}:${await sha256Hex(`${action}?${sortedParams}`)}`;
}

function htmlTitle(text: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
  return match?.[1]?.trim().slice(0, 200) ?? null;
}

/** The CKAN action URL, on the home proxy when it's configured, otherwise direct. */
export function actionUrl(env: DatagovtEnv, action: string): { url: URL; headers: Record<string, string> } {
  const headers: Record<string, string> = { "User-Agent": USER_AGENT };
  if (env.WAYBACK_PROXY_URL && env.WAYBACK_PROXY_KEY) {
    const direct = new URL(`${BASE_URL}/${action}`);
    headers["X-Wayback-Key"] = env.WAYBACK_PROXY_KEY;
    return { url: new URL(`${PROXY_PREFIX}${direct.pathname}`, env.WAYBACK_PROXY_URL), headers };
  }
  return { url: new URL(`${BASE_URL}/${action}`), headers };
}

async function callAction<T>(env: DatagovtEnv, action: string, query: Record<string, string>): Promise<T> {
  const { url, headers } = actionUrl(env, action);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

  // Path only, never the full URL: query params can carry a caller's raw `sql`/`filters` value
  // (datastore_search_sql, datastore_search), which shouldn't end up sitting in Workers Logs.
  console.log(`[datagovt] ${action} request:`, url.pathname);

  let response: Response;
  try {
    // Through the proxy, never follow a redirect: fetch would re-send X-Wayback-Key to wherever the
    // Location points. A 3xx then surfaces as a non-OK upstream error below instead.
    const redirect: RequestInit["redirect"] = "X-Wayback-Key" in headers ? "manual" : "follow";
    response = await fetchWithBackoff(url, { headers, redirect }, { retryOn: shouldRetryCkanResponse });
  } catch (error) {
    console.error(
      `[datagovt] ${action} fetch failed:`,
      error instanceof Error ? error.message : String(error),
      `path=${url.pathname}`,
    );
    throw new UpstreamFetchError(SOURCE, action, error);
  }

  if (!response.ok) {
    console.error(
      `[datagovt] ${action} upstream HTTP error:`,
      `status=${response.status} ${response.statusText}`,
      `path=${url.pathname}`,
    );
    throw new UpstreamHttpError(SOURCE, response);
  }

  let body: CkanResponse<T>;
  const text = await response.text();
  try {
    body = JSON.parse(text) as CkanResponse<T>;
  } catch (error) {
    // Log enough of the non-JSON page (content type, <title>, opening text) to tell a maintenance
    // page from a bot challenge or a moved endpoint, without dumping the whole document.
    console.error(
      `[datagovt] ${action} response was not valid JSON:`,
      error instanceof Error ? error.message : String(error),
      `path=${url.pathname}`,
      `status=${response.status}`,
      `content-type=${response.headers.get("content-type") ?? "none"}`,
      `title=${JSON.stringify(htmlTitle(text))}`,
      `head=${JSON.stringify(text.slice(0, 300))}`,
    );
    throw new UpstreamFetchError(SOURCE, action, error);
  }

  if (!body.success) {
    const message = body.error?.message ?? "unknown error";
    console.error(`[datagovt] ${action} CKAN reported failure:`, message, `path=${url.pathname}`);
    throw new UpstreamActionError(SOURCE, action, message);
  }

  console.log(`[datagovt] ${action} succeeded.`);
  return body.result;
}

export async function searchDatasets(env: DatagovtEnv, params: {
  query: string;
  rows: number;
  start: number;
}): Promise<{ count: number; results: CkanPackage[] }> {
  return callAction(env, "package_search", {
    q: params.query,
    rows: String(params.rows),
    start: String(params.start),
    // CKAN's own default is "score desc, metadata_modified desc" — reproduced explicitly here
    // plus a `name asc` tiebreak, so two datasets tied on both score and modified timestamp
    // (common for a batch import) still paginate deterministically instead of relying on
    // Solr's undocumented tie-break order.
    sort: "score desc, metadata_modified desc, name asc",
  });
}

export async function getDataset(env: DatagovtEnv, idOrSlug: string): Promise<CkanPackage> {
  return callAction(env, "package_show", { id: idOrSlug });
}

export type DatastoreRecord = Record<string, string | number | boolean | null>;

export async function datastoreSearch(env: DatagovtEnv, params: {
  resourceId: string;
  query?: string;
  filters?: Record<string, string>;
  limit: number;
  offset: number;
}): Promise<{ total: number; records: DatastoreRecord[] }> {
  const query: Record<string, string> = {
    resource_id: params.resourceId,
    limit: String(params.limit),
    offset: String(params.offset),
    // CKAN's datastore_search gives NO ordering guarantee for LIMIT/OFFSET without an explicit
    // `sort` — confirmed live: the same paginated query re-run with an unchanged offset can
    // return a different slice of rows, which silently duplicates some records across pages and
    // drops others entirely. `_id` is the datastore's always-present internal primary key, so
    // it's a safe, stable tiebreak for every resource regardless of whether `q` is also set.
    //
    // Trade-off, deliberately accepted: when `q` is set, this discards CKAN's implicit
    // relevance ordering (confirmed live — `sort=rank`/`sort=rank desc` is rejected as an
    // invalid sort value, so relevance can't be combined with a stable tiebreak the way
    // `score desc, name asc` works for `searchDatasets` above). A broad single-word `q` can
    // therefore return its best match outside the first page. Correctness wins here: the
    // alternative (no explicit sort when `q` is set) reproduces the exact bug this fixes —
    // confirmed live for `q=Canterbury`, where many rows tie on relevance and Postgres' tie-break
    // order for LIMIT/OFFSET is undefined, silently corrupting counts across pages. A broad
    // free-text search still surfaces `total_count`/the truncation notice so a caller can narrow
    // further; a silently incomplete or duplicated result set gives no such signal.
    sort: "_id",
  };
  if (params.query) query.q = params.query;
  if (params.filters) query.filters = JSON.stringify(params.filters);

  const result = await callAction<{ total: number; records: DatastoreRecord[] }>(env, "datastore_search", query);
  return result;
}

const SELECT_ONLY = /^\s*select\b/i;

/**
 * Raw SQL escape hatch over CKAN's datastore_search_sql, restricted to read-only
 * SELECT statements. This proxies an already-public, unauthenticated government
 * endpoint — it grants no privilege the caller didn't already have. The SELECT_ONLY
 * check alone only anchors the *start* of the string, so a payload like
 * "SELECT 1; <anything>" would pass it — reject any semicolon outright rather than
 * trying to parse whether it's "just" a trailing one. A single SELECT statement
 * never needs one here.
 */
export async function datastoreSearchSql(env: DatagovtEnv, sql: string): Promise<{ records: DatastoreRecord[] }> {
  if (!SELECT_ONLY.test(sql)) {
    throw new SqlValidationError("Only SELECT statements are permitted.");
  }
  if (sql.includes(";")) {
    throw new SqlValidationError("Only a single SELECT statement is permitted — remove the ';'.");
  }
  return callAction<{ records: DatastoreRecord[] }>(env, "datastore_search_sql", { sql });
}
