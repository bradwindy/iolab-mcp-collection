import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { describePage, normalizeLimit, normalizeOffset, paginate } from "../src/pagination.js";

const pagingOptions = fc.record({
  defaultLimit: fc.integer({ min: 1, max: 30 }),
  maxLimit: fc.integer({ min: 1, max: 30 }),
});

describe("pagination (property)", () => {
  it("visits every item exactly once, in order, when a caller follows next_offset", async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer(), { maxLength: 200 }), fc.option(fc.integer({ min: -5, max: 60 }), { nil: undefined }), pagingOptions, (items, limit, opts) => {
        const seen: number[] = [];
        let offset: number | null = 0;
        let pages = 0;
        while (offset !== null) {
          const page: ReturnType<typeof paginate<number>> = paginate(items, limit === undefined ? { offset } : { limit, offset }, opts);
          expect(page.total_count).toBe(items.length);
          seen.push(...page.items);
          offset = page.next_offset;
          pages += 1;
          // A page always makes progress, so the loop ends within items.length pages (plus one empty page).
          expect(pages).toBeLessThanOrEqual(items.length + 1);
        }
        expect(seen).toEqual(items);
      }),
    );
  });

  it("never returns more than the clamped limit, and has_more agrees with next_offset", async () => {
    await fc.assert(
      fc.property(fc.array(fc.nat(), { maxLength: 100 }), fc.double({ noNaN: false }), fc.double({ noNaN: false }), pagingOptions, (items, limit, offset, opts) => {
        const page = paginate(items, { limit, offset }, opts);
        expect(page.items.length).toBeLessThanOrEqual(normalizeLimit(limit, opts));
        expect(page.has_more).toBe(page.next_offset !== null);
      }),
    );
  });

  it("normalizes any number to a usable limit and offset", async () => {
    await fc.assert(
      fc.property(fc.double(), pagingOptions, (value, opts) => {
        const limit = normalizeLimit(value, opts);
        expect(Number.isInteger(limit) && limit >= 1).toBe(true);
        expect(limit).toBeLessThanOrEqual(Math.max(opts.maxLimit, opts.defaultLimit));
        const offset = normalizeOffset(value);
        expect(Number.isInteger(offset) && offset >= 0).toBe(true);
      }),
    );
  });

  it("describePage points at the next unseen item exactly when one exists", async () => {
    await fc.assert(
      fc.property(fc.nat(500), fc.nat(500), fc.nat(500), (offset, returned, total) => {
        const page = describePage({ offset, returned, total_count: total });
        if (offset + returned < total) expect(page.next_offset).toBe(offset + returned);
        else expect(page.next_offset).toBeNull();
      }),
    );
  });
});
