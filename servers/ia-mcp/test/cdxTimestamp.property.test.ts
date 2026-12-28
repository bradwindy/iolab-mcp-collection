import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cdxTimestampToIso, padCdxTimestamp } from "../src/clients/wayback.js";

/**
 * Any timestamp the tools accept (`^\d{4,14}$`, Wayback's YYYY[MMDDhhmmss]) must become a real
 * instant. A year-only target such as "2020" used to become "2020--T00:00:00Z", so
 * ia_wayback_find_nearest_capture computed NaN days and failed its own output schema.
 */
const validTimestamp = fc
  .record({
    year: fc.integer({ min: 1996, max: 2099 }),
    month: fc.integer({ min: 1, max: 12 }),
    // Every day a month really has, so prefixes such as "2020063" (from June 30th) come up.
    day: fc.integer({ min: 1, max: 31 }),
    hour: fc.integer({ min: 0, max: 23 }),
    minute: fc.integer({ min: 0, max: 59 }),
    second: fc.integer({ min: 0, max: 59 }),
    length: fc.integer({ min: 4, max: 14 }),
  })
  .filter(({ year, month, day }) => day <= new Date(Date.UTC(year, month, 0)).getUTCDate())
  .map(({ year, month, day, hour, minute, second, length }) => {
    const pad = (n: number) => String(n).padStart(2, "0");
    const full = `${year}${pad(month)}${pad(day)}${pad(hour)}${pad(minute)}${pad(second)}`;
    return { full, prefix: full.slice(0, length) };
  });

describe("cdxTimestampToIso (property)", () => {
  it("turns every accepted timestamp into a parseable ISO instant", async () => {
    await fc.assert(
      fc.property(validTimestamp, ({ prefix }) => {
        const iso = cdxTimestampToIso(prefix);
        expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        expect(Number.isNaN(Date.parse(iso))).toBe(false);
      }),
    );
  });

  it("keeps every digit it was given", async () => {
    await fc.assert(
      fc.property(validTimestamp, ({ prefix }) => {
        const digits = cdxTimestampToIso(prefix).replace(/\D/g, "");
        expect(digits.startsWith(prefix)).toBe(true);
      }),
    );
  });

  it("reads a full 14-digit timestamp exactly", async () => {
    await fc.assert(
      fc.property(validTimestamp, ({ full }) => {
        const iso = cdxTimestampToIso(full);
        expect(iso.replace(/\D/g, "")).toBe(full);
      }),
    );
  });

  it("treats a year-only timestamp as the start of that year", () => {
    expect(cdxTimestampToIso("2020")).toBe("2020-01-01T00:00:00Z");
  });
});

describe("padCdxTimestamp", () => {
  it.each([
    ["2020", "20200101000000"],
    ["202006", "20200601000000"],
    ["20201", "20201001000000"], // a month cut after one digit is filled with 0, not 1
    ["2020061", "20200610000000"],
    ["2020063", "20200630000000"],
    ["2020023", "20200229000000"], // "Feb 30" would roll into March: clamped to the month's last day
    ["2021023", "20210228000000"],
    ["202013", "20201201000000"], // no 13th month
    ["2020060112", "20200601120000"],
    ["20201301000000", "20201201000000"], // full-length input is checked too
    ["00000229", "00000229000000"], // year 0 is a (proleptic) leap year
  ])("pads %s to %s", (input, expected) => {
    expect(padCdxTimestamp(input)).toBe(expected);
  });

  it("always gives a real calendar instant", async () => {
    await fc.assert(
      fc.property(fc.stringMatching(/^\d{4,14}$/), (input) => {
        fc.pre(Number(input.slice(0, 4)) >= 1000);
        const iso = cdxTimestampToIso(input);
        const parsed = new Date(iso);
        expect(Number.isNaN(parsed.getTime())).toBe(false);
        // A rolled-over date (Feb 30 -> Mar 1) would not print back the same.
        expect(parsed.toISOString().replace(".000", "")).toBe(iso);
      }),
    );
  });
});

