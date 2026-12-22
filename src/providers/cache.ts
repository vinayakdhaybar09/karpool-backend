/**
 * Remembers answers for a while, so identical searches cost one call. Holding the promise also
 * joins requests that arrive together. In memory: enough for one server.
 */
export function createCache<T>(ttlMs: number, now: () => Date, max = 500) {
  const entries = new Map<string, { until: number; value: Promise<T> }>();
  return (key: string, load: () => Promise<T>): Promise<T> => {
    const found = entries.get(key);
    if (found && found.until > now().getTime()) return found.value;
    const value = load();
    entries.delete(key);
    entries.set(key, { until: now().getTime() + ttlMs, value });
    // A failure is not an answer: the next request tries again.
    value.catch(() => entries.delete(key));
    if (entries.size > max) entries.delete(entries.keys().next().value!);
    return value;
  };
}
