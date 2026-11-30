/**
 * Cache keys are kept to 512 **bytes**. This began as Workers KV's hard limit (the cache now uses
 * the Workers Cache API, see `cached` in @iolab/mcp-kit, but short keys still keep cache URLs and
 * log lines compact). Under KV, a longer key made `get()` and `put()` both fail, so an
 * over-long key broke a tool before it reaches the upstream API rather than merely missing the
 * cache. That is easy to hit here: `wikimedia_get_page_metadata` accepts 50 titles per call, and
 * 50 x "Kiwi (bird)" already exceeds the limit, as do 20 titles containing macrons (te reo Māori
 * titles cost two bytes per macron).
 *
 * So any key built from caller-supplied text of unbounded length goes through `cacheKey`, which
 * hashes the variable part once it would push the key over a safe threshold.
 */

/** Key length cap, inherited from Workers KV's hard limit. */
const MAX_KEY_BYTES = 512;

/** Headroom under the limit, so a key that squeaks under today doesn't break on a longer title. */
const SAFE_KEY_BYTES = 400;

const encoder = new TextEncoder();

export function byteLength(value: string): number {
  return encoder.encode(value).length;
}

/**
 * Build a cache key from a fixed prefix and a variable part, hashing the variable part when the
 * whole key would otherwise exceed that cap. The prefix is always left readable so keys stay
 * greppable in practice.
 */
export async function cacheKey(prefix: string, variable: string): Promise<string> {
  const plain = `${prefix}:${variable}`;
  if (byteLength(plain) <= SAFE_KEY_BYTES) return plain;

  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(variable));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const hashed = `${prefix}:sha256-${hex}`;
  // A hashed key is prefix + 71 bytes; only an absurd prefix could still overflow, and silently
  // returning an unusable key would resurrect exactly the bug this module exists to prevent.
  if (byteLength(hashed) > MAX_KEY_BYTES) {
    throw new Error(`Cache key prefix '${prefix}' is too long to hash into a cache key within the 512-byte cap.`);
  }
  return hashed;
}
