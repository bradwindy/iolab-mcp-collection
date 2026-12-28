import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decodeEntities, stripInlineHtml } from "../src/html.js";
import { truncateAtWord } from "../src/tools/getPage.js";

/** The minimal HTML escaping any page applies to text, which decodeEntities must undo exactly. */
function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function hasLoneSurrogate(text: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}

describe("decodeEntities (property)", () => {
  it("undoes HTML escaping exactly, so escaped text never decodes twice", async () => {
    await fc.assert(
      fc.property(fc.string({ unit: "grapheme", maxLength: 80 }), (text) => {
        expect(decodeEntities(escapeHtml(text))).toBe(text);
      }),
    );
  });

  it("leaves text with no ampersand untouched", async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 80 }).filter((text) => !text.includes("&")), (text) => {
        expect(decodeEntities(text)).toBe(text);
      }),
    );
  });

  it("never produces a lone surrogate from any numeric character reference", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 0x1fffff }), fc.boolean(), (code, hex) => {
        const reference = hex ? `&#x${code.toString(16)};` : `&#${code};`;
        expect(hasLoneSurrogate(decodeEntities(`a${reference}b`))).toBe(false);
      }),
    );
  });
});

describe("truncateAtWord (property)", () => {
  const textAndBudget = fc.record({
    text: fc.string({ unit: fc.constantFrom("a", "b", " ", "\n", "😀", "語"), maxLength: 300 }),
    maxChars: fc.integer({ min: 1, max: 300 }),
  });

  it("returns short text unchanged", async () => {
    await fc.assert(
      fc.property(textAndBudget, ({ text, maxChars }) => {
        fc.pre(text.length <= maxChars);
        expect(truncateAtWord(text, maxChars)).toBe(text);
      }),
    );
  });

  it("cuts long text to a prefix within the budget, marked with an ellipsis, never splitting a character", async () => {
    await fc.assert(
      fc.property(textAndBudget, ({ text, maxChars }) => {
        fc.pre(text.length > maxChars);
        const result = truncateAtWord(text, maxChars);
        expect(result.endsWith("…")).toBe(true);
        const kept = result.slice(0, -1);
        expect(kept.length).toBeLessThanOrEqual(maxChars);
        expect(text.startsWith(kept)).toBe(true);
        expect(hasLoneSurrogate(kept)).toBe(false);
      }),
    );
  });
});

describe("stripInlineHtml (property)", () => {
  // Plain words: no markup or entity characters, so the expected text is known without decoding.
  const word = fc.stringMatching(/^[A-Za-z0-9āēīōū.,'-]{1,12}$/);
  const tag = fc.constantFrom("span", "b", "i", "a", "em");

  it("keeps the words and drops every tag, with whitespace collapsed", async () => {
    await fc.assert(
      fc.property(fc.array(fc.tuple(word, fc.option(tag, { nil: undefined })), { minLength: 1, maxLength: 20 }), (parts) => {
        const html = parts
          .map(([w, t]) => (t ? `<${t} class="searchmatch">${w}</${t}>` : w))
          .join(" \n ");
        expect(stripInlineHtml(html)).toBe(parts.map(([w]) => w).join(" "));
      }),
    );
  });

  it("never leaves a tag behind", async () => {
    await fc.assert(
      fc.property(fc.array(fc.oneof(word, tag.map((t) => `<${t}>`), tag.map((t) => `</${t}>`)), { maxLength: 30 }), (parts) => {
        expect(stripInlineHtml(parts.join(""))).not.toMatch(/<\/?(span|b|i|a|em)>/);
      }),
    );
  });
});
