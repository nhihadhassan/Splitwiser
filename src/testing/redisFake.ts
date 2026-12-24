// A shared in-memory Redis, with expiry, for tests that drive the real server functions.
export function createRedisFake() {
  const values = new Map<string, { value: unknown; expiresAt: number }>();
  const memory = {
    values,
    /** Set to make every command fail at once, or never answer. */
    trouble: null as null | "failing" | "hanging",
    /** Runs before each command, so a test can cut Redis off at an exact point. */
    before: null as null | ((command: string) => void),
  };
  const read = <T>(key: string): T | null => {
    const entry = values.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      values.delete(key);
      return null;
    }
    return structuredClone(entry.value) as T;
  };
  const write = (key: string, value: unknown, expiresAt = values.get(key)?.expiresAt ?? Infinity) => { values.set(key, { value: structuredClone(value), expiresAt }); };
  const scores = (key: string) => read<Record<string, number>>(key) ?? {};
  const run = async <T>(command: string, work: () => T): Promise<T> => {
    memory.before?.(command);
    if (memory.trouble === "hanging") return new Promise(() => undefined);
    if (memory.trouble === "failing") throw new Error("Redis is unavailable.");
    return work();
  };
  class Redis {
    get(key: string) { return run("get", () => read(key)); }
    mget(...keys: string[]) { return run("mget", () => keys.map((key) => read(key))); }
    set(key: string, value: unknown, options?: { ex?: number }) {
      return run("set", () => { write(key, value, options?.ex ? Date.now() + options.ex * 1_000 : Infinity); return "OK"; });
    }
    expire(key: string, seconds: number) {
      return run("expire", () => { const value = read(key); if (value === null) return 0; write(key, value, Date.now() + seconds * 1_000); return 1; });
    }
    zadd(key: string, ...input: Array<{ gt?: boolean } | { score: number; member: string }>) {
      return run("zadd", () => {
        const [entry] = input.filter((item): item is { score: number; member: string } => "member" in item);
        const all = scores(key);
        const onlyUp = input.some((item) => "gt" in item && item.gt);
        if (!onlyUp || !(all[entry.member] >= entry.score)) write(key, { ...all, [entry.member]: entry.score });
        return 1;
      });
    }
    zscore(key: string, member: string) { return run("zscore", () => scores(key)[member] ?? null); }
    zcount(key: string, from: number) { return run("zcount", () => Object.values(scores(key)).filter((score) => score >= from).length); }
    zremrangebyscore(key: string, from: number, to: number) {
      return run("zremrangebyscore", () => write(key, Object.fromEntries(Object.entries(scores(key)).filter(([, score]) => score < from || score > to))));
    }
    zrange(key: string) { return run("zrange", () => Object.entries(scores(key)).sort((a, b) => a[1] - b[1]).map(([member]) => member)); }
  }
  return { memory, module: { Redis } };
}
