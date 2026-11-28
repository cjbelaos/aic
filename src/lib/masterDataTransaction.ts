import { currentActor, inTransaction, pgErrorCode, txQuery } from "@/lib/db/postgres";

export async function writeMasterData<T>(tab: string, work: () => Promise<T>, actorUserId?: string): Promise<T> {
  const actor = currentActor() ?? actorUserId ?? (await (await import("@/lib/auth/session")).getSession())?.userId;
  if (!actor) throw new Error("Sign in again to make this change.");
  return inTransaction(actor, async () => {
    await txQuery("select pg_advisory_xact_lock(hashtext($1))", [`aic:${tab}-id`]);
    return work();
  });
}

export async function deleteMasterRecord(sql: string, key: string | number, label: string): Promise<void> {
  try {
    const deleted = await txQuery(sql, [key]);
    if (!deleted.length) throw new Error(`${label} not found.`);
  } catch (error) {
    if (pgErrorCode(error) === "23503") throw new Error(`${label} is in use and can't be deleted.`);
    throw error;
  }
}
