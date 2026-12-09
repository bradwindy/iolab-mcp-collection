/**
 * A minimal in-memory stand-in for a Workers KV namespace, satisfying @iolab/mcp-kit's
 * CacheNamespace structural interface (get/put are all `cached()` uses), plus `list` and `delete` so a
 * test can empty it between cases.
 */
export function createFakeKv() {
  const store = new Map<string, string>();
  return {
    async get(key: string): Promise<string | null> {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string): Promise<void> {
      store.set(key, value);
    },
    async list(): Promise<{ keys: { name: string }[] }> {
      return { keys: [...store.keys()].map((name) => ({ name })) };
    },
    async delete(key: string): Promise<void> {
      store.delete(key);
    },
  };
}
