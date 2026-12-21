import { AsyncLocalStorage } from "node:async_hooks";
import { Pool, type PoolClient } from "pg";

/**
 * PostgreSQL access for the Supabase migration (plan §4). Modules switch from
 * Google Sheets to PostgreSQL when DATA_BACKEND=postgres; production stays on
 * Sheets until cutover. DATABASE_URL is the app login role (aic_web) through
 * the Supabase transaction pooler. Server-only: never import from a client
 * component.
 */
export function isPostgresBackend(): boolean {
  return process.env.DATA_BACKEND === "postgres";
}

const globalForPool = globalThis as typeof globalThis & { __aicPgPool?: Pool };

function pool(): Pool {
  if (!globalForPool.__aicPgPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set.");
    globalForPool.__aicPgPool = new Pool({
      connectionString,
      // Supabase's pooler presents its own CA; the connection is still encrypted.
      ssl: { rejectUnauthorized: false },
      // Serverless functions each hold a few connections; the pooler multiplexes them.
      max: 3,
      idleTimeoutMillis: 10_000,
      // A save that cannot get a connection fails cleanly instead of hanging.
      connectionTimeoutMillis: 10_000,
    });
  }
  return globalForPool.__aicPgPool;
}

/**
 * Runs a read query and returns its rows. Inside a save it runs on the save's own connection (so it
 * sees the save's writes and never waits for a second pooled connection), as a savepoint: a failing
 * read that the caller tolerates undoes only itself and leaves the save usable.
 */
export async function dbQuery<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  const open = transactions.getStore();
  if (!open) return (await pool().query<T>(sql, params)).rows;
  // A transaction has one connection. Reads started together (Promise.all) take turns, so their
  // savepoints cannot interleave and one tolerated failure cannot undo another read's savepoint.
  const run = () => inTransaction(open.actor, () => txQuery<T>(sql, params));
  const result = (readQueue.get(open.client) ?? Promise.resolve()).then(run);
  readQueue.set(open.client, result.catch(() => {}));
  return result;
}

const readQueue = new WeakMap<PoolClient, Promise<unknown>>();

type OpenTransaction = { client: PoolClient; actor: string; depth: number };
const transactions = new AsyncLocalStorage<OpenTransaction>();

/**
 * Runs `work` in one transaction stamped with the acting user, so the audit
 * trigger fills created_by/updated_by (writes without an actor are rejected by
 * the database). Every module write made inside `work` through txQuery joins
 * this transaction, so a save spanning several modules commits or rolls back
 * as one. Called while a transaction is already open, it joins it as a
 * savepoint: its own failure undoes only its own writes, and the outer actor
 * stays in effect.
 */
export async function inTransaction<T>(actor: string, work: () => Promise<T>): Promise<T> {
  const open = transactions.getStore();
  if (open) {
    const savepoint = `sp_${open.depth + 1}`;
    await open.client.query(`savepoint ${savepoint}`);
    try {
      const result = await transactions.run({ ...open, depth: open.depth + 1 }, work);
      await open.client.query(`release savepoint ${savepoint}`);
      return result;
    } catch (error) {
      await open.client.query(`rollback to savepoint ${savepoint}`).catch(() => {});
      throw error;
    }
  }
  if (!actor.trim()) throw new Error("A database write needs the acting user.");
  const client = await pool().connect();
  try {
    await client.query("begin");
    await client.query("select set_config('aic.actor', $1, true)", [actor]);
    const result = await transactions.run({ client, actor, depth: 0 }, work);
    // A statement that failed and was caught leaves the transaction aborted; PostgreSQL then answers
    // COMMIT with ROLLBACK and no error. Report that as a failed save, never as success.
    const committed = await client.query("commit");
    if (committed.command !== "COMMIT") throw new Error("The save was rolled back because one of its steps failed.");
    // Realtime Sheets mirror: the committed change is copied to Google Sheets right after the response, not 10 minutes later.
    if (!actor.startsWith("system:mirror")) void import("@/lib/mirror/kick").then((module) => module.kickMirror()).catch(() => {});
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Runs a statement in the current transaction (see inTransaction). */
export async function txQuery<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  const open = transactions.getStore();
  if (!open) throw new Error("No database transaction is open.");
  return (await open.client.query<T>(sql, params)).rows;
}

/** The acting user of the open transaction, if any. */
export function currentActor(): string | undefined {
  return transactions.getStore()?.actor;
}

/** inTransaction with direct access to the client, for single-statement writes. */
export async function withTransaction<T>(actor: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return inTransaction(actor, () => work(transactions.getStore()!.client));
}

/**
 * Runs `work` while holding a named lock, without wrapping it: its writes commit on their own,
 * so a record made before a side effect survives a crash. Returns null when the lock is taken.
 */
export async function tryExclusive<T>(name: string, work: () => Promise<T>): Promise<{ result: T } | null> {
  const client = await pool().connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{ locked: boolean }>("select pg_try_advisory_xact_lock(hashtext($1)) as locked", [name]);
    return rows[0].locked ? { result: await work() } : null;
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

/** Postgres error code, e.g. 23505 unique_violation or 23503 foreign_key_violation. */
export function pgErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : undefined;
}
