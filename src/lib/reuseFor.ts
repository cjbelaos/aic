/**
 * One load shared by everything that asks within `ms`. A failed load is not kept,
 * so the next call tries again.
 */
export function reuseFor<T>(load: () => Promise<T>, ms: number) {
  let entry: { at: number; value: Promise<T> } | null = null;
  return {
    get(): Promise<T> {
      if (!entry || Date.now() - entry.at > ms) {
        const created = { at: Date.now(), value: load() };
        entry = created;
        created.value.catch(() => { if (entry === created) entry = null; });
      }
      return entry.value;
    },
    clear() {
      entry = null;
    },
  };
}
