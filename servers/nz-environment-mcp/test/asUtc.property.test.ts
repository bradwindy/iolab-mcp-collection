import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { asUtc } from "../src/clients/geonetFdsn.js";

const zonelessTime = fc
  .date({ min: new Date("1900-01-01T00:00:00Z"), max: new Date("2100-01-01T00:00:00Z"), noInvalidDate: true })
  .map((date) => date.toISOString().slice(0, 19));

describe("asUtc (property)", () => {
  it("reads a zoneless GeoNet time as UTC, never as local time", async () => {
    await fc.assert(
      fc.property(zonelessTime, (time) => {
        expect(Date.parse(asUtc(time))).toBe(Date.parse(`${time}Z`));
      }),
    );
  });

  it("is idempotent, so a time that already has a zone keeps it", async () => {
    await fc.assert(
      fc.property(zonelessTime, fc.constantFrom("", "Z", "+12:00", "-0300"), (time, zone) => {
        const once = asUtc(time + zone);
        expect(asUtc(once)).toBe(once);
        if (zone) expect(once).toBe(time + zone);
      }),
    );
  });
});
