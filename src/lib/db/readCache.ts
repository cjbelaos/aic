import { currentActor, dbQuery } from "@/lib/db/postgres";

/**
 * Read cache (Supabase egress, Dec 2026). Most screens read whole tables, and on the free plan every byte the
 * database sends counts against the 5.5 GB monthly egress. A read made here is kept in this server's memory and
 * reused while its table's version (aic.table_versions, migration 20261222100000) is unchanged, so a repeat read
 * of an unchanged table costs one small version lookup instead of the whole table.
 *
 * Never stale: every committed change gives the table a version nobody has seen before, the version is looked up
 * before the rows are read (so cached rows are always at least as new as their version), and reads inside a save
 * always go to the database so the save sees its own writes. A table with no version row, or a database without
 * the migration, is read directly. Set AIC_READ_CACHE=off to turn the cache off.
 *
 * Rows returned are shared with the cache: callers must copy before changing them.
 */

type Entry = { version: string; rows: readonly object[] };

const MAX_ENTRIES = 200;
/** After the version table could not be read (migration not applied yet), read directly for this long before trying again. */
const RETRY_AFTER_MS = 60_000;

const globalForCache = globalThis as typeof globalThis & {
  __aicReadCache?: { entries: Map<string, Entry>; inFlight: Map<string, Promise<object[]>>; offUntil: number; stats: CacheStats };
};

export interface CacheStats { hits: number; misses: number; direct: number }

function state() {
  globalForCache.__aicReadCache ??= { entries: new Map(), inFlight: new Map(), offUntil: 0, stats: { hits: 0, misses: 0, direct: 0 } };
  return globalForCache.__aicReadCache;
}

const tableName = (table: string) => table.replace(/^aic\./, "").replace(/"/g, "");

async function versionOf(table: string): Promise<string | null> {
  const s = state();
  if (s.offUntil > Date.now()) return null;
  try {
    const rows = await dbQuery<{ v: string }>("select version::text as v from aic.table_versions where table_name = $1", [tableName(table)]);
    return rows[0]?.v ?? null;
  } catch {
    // Most likely the migration is not applied yet. The real read below reports any connection problem.
    s.offUntil = Date.now() + RETRY_AFTER_MS;
    return null;
  }
}

/**
 * Runs a read of `table` (for example "aic.products"), reusing the last result of the same SQL and parameters
 * while the table is unchanged. Only for reads whose result depends on that one table alone: no joins, subqueries
 * on other tables, or time functions such as now().
 */
export async function cachedRead<T extends object>(table: string, sql: string, params: unknown[] = []): Promise<readonly T[]> {
  const s = state();
  if (process.env.AIC_READ_CACHE === "off" || currentActor() !== undefined) {
    s.stats.direct++;
    return dbQuery<T>(sql, params);
  }
  const version = await versionOf(table);
  if (version === null) {
    s.stats.direct++;
    return dbQuery<T>(sql, params);
  }
  const key = `${tableName(table)}\u0000${sql}\u0000${JSON.stringify(params)}`;
  const hit = s.entries.get(key);
  if (hit && hit.version === version) {
    s.stats.hits++;
    s.entries.delete(key); // most recently used last
    s.entries.set(key, hit);
    return hit.rows as readonly T[];
  }
  s.stats.misses++;
  // Identical reads started together (one screen's parallel requests) share one trip to the database.
  const flight = `${key}\u0000${version}`;
  let pending = s.inFlight.get(flight);
  if (!pending) {
    pending = dbQuery<T>(sql, params).finally(() => s.inFlight.delete(flight));
    s.inFlight.set(flight, pending);
  }
  const rows = await pending;
  s.entries.delete(key);
  s.entries.set(key, { version, rows });
  while (s.entries.size > MAX_ENTRIES) s.entries.delete(s.entries.keys().next().value as string);
  return rows as readonly object[] as readonly T[];
}

/** Hit and miss counts of this server instance (for tests and diagnostics). */
export function readCacheStats(): CacheStats {
  return { ...state().stats };
}

/** Empties the cache (tests). */
export function clearReadCache(): void {
  const s = state();
  s.entries.clear();
  s.inFlight.clear();
  s.offUntil = 0;
  s.stats = { hits: 0, misses: 0, direct: 0 };
}
