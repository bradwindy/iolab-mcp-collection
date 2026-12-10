import { afterEach, describe, expect, it, vi } from "vitest";
import { waybackFindNearestCaptureHandler } from "../src/tools/waybackFindNearestCapture.js";
import { fakeEnv } from "./support/fakeEnv.js";

function cdxResponse(rows: string[][]) {
  const body = [["urlkey", "timestamp", "original", "mimetype", "statuscode", "digest", "length"], ...rows];
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

describe("ia_wayback_find_nearest_capture", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns both the nearest-before and nearest-after capture, and picks the closer one", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(input.toString());
      // to=<target>&limit=-1 -> nearest before; from=<target>&limit=1 -> nearest after.
      if (url.searchParams.get("limit") === "-1") {
        return Promise.resolve(cdxResponse([["k", "20150610000000", "https://example.org/", "text/html", "200", "B", "10"]]));
      }
      return Promise.resolve(cdxResponse([["k", "20150620000000", "https://example.org/", "text/html", "200", "A", "10"]]));
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await waybackFindNearestCaptureHandler({ url: "https://example.org/", target_date: "20150615" }, fakeEnv());

    expect(result.structuredContent?.nearest_before).toMatchObject({ timestamp: "20150610000000" });
    expect(result.structuredContent?.nearest_after).toMatchObject({ timestamp: "20150620000000" });
    // Both are 5 days from the target — before wins the tie per the handler's <=.
    expect(result.structuredContent?.closest).toBe("before");
  });

  it("falls back to whichever side exists when the other has no captures", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(input.toString());
      if (url.searchParams.get("limit") === "-1") {
        return Promise.resolve(cdxResponse([["k", "20150610000000", "https://example.org/", "text/html", "200", "B", "10"]]));
      }
      return Promise.resolve(cdxResponse([]));
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await waybackFindNearestCaptureHandler({ url: "https://example.org/", target_date: "20150615" }, fakeEnv());

    expect(result.structuredContent?.nearest_after).toBeNull();
    expect(result.structuredContent?.closest).toBe("before");
  });

  it("accepts a year-only target date and measures days from the start of that year", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = new URL(input.toString());
        if (url.searchParams.get("limit") === "-1") {
          return Promise.resolve(cdxResponse([["k", "20191222000000", "https://example.org/", "text/html", "200", "B", "10"]]));
        }
        return Promise.resolve(cdxResponse([["k", "20200111000000", "https://example.org/", "text/html", "200", "A", "10"]]));
      }),
    );

    const result = await waybackFindNearestCaptureHandler({ url: "https://example.org/", target_date: "2020" }, fakeEnv());

    expect(result.isError).toBeFalsy();
    // 2019-12-22 is 10 days before 2020-01-01, 2020-01-11 is 10 days after.
    expect(result.structuredContent?.nearest_before).toMatchObject({ days_from_target: 10 });
    expect(result.structuredContent?.nearest_after).toMatchObject({ days_from_target: 10 });
  });

  it("never reports a capture later in the target year as the nearest before", async () => {
    // A fake CDX that reads bounds the way Wayback does: a partial `to` covers its whole period
    // ("2020" means up to 2020-12-31 23:59:59), a partial `from` starts at the period's start.
    const captures = ["20191222000000", "20201130000000"];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = new URL(input.toString());
        const to = url.searchParams.get("to");
        const from = url.searchParams.get("from");
        const matching = captures.filter(
          (ts) => (to === null || ts.slice(0, to.length) <= to) && (from === null || ts.slice(0, from.length) >= from),
        );
        const rows = url.searchParams.get("limit") === "-1" ? matching.slice(-1) : matching.slice(0, 1);
        return Promise.resolve(cdxResponse(rows.map((ts) => ["k", ts, "https://example.org/", "text/html", "200", "D", "10"])));
      }),
    );

    const result = await waybackFindNearestCaptureHandler({ url: "https://example.org/", target_date: "2020" }, fakeEnv());

    expect(result.structuredContent?.nearest_before).toMatchObject({ timestamp: "20191222000000", days_from_target: 10 });
    expect(result.structuredContent?.nearest_after).toMatchObject({ timestamp: "20201130000000" });
    expect(result.structuredContent?.closest).toBe("before");
  });
});
