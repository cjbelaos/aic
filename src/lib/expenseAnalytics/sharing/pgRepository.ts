import { dbQuery, withTransaction } from "@/lib/db/postgres";
import type { ShareRecord, ShareRepository } from "@/lib/expenseAnalytics/sharing/service";

type Row = {
  id: string; name: string; mode: ShareRecord["mode"]; token_digest: string; settings: ShareRecord["settings"];
  creator_id: string; expires_at: Date | null; revoked_at: Date | null; snapshot: ShareRecord["snapshot"];
  view_count: number; first_viewed_at: Date | null; last_viewed_at: Date | null; created_at: Date | null;
};
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
const toRecord = (r: Row): ShareRecord => ({
  id: r.id, name: r.name, mode: r.mode, tokenDigest: r.token_digest, settings: r.settings, creatorId: r.creator_id,
  expiresAt: iso(r.expires_at), revokedAt: iso(r.revoked_at), snapshot: r.snapshot, viewCount: r.view_count,
  firstViewedAt: iso(r.first_viewed_at), lastViewedAt: iso(r.last_viewed_at), createdAt: iso(r.created_at) ?? "",
});

const LIST_COLUMNS = "id, name, mode, token_digest, settings, creator_id, expires_at, revoked_at, null::jsonb as snapshot, view_count, first_viewed_at, last_viewed_at, created_at";

const COLUMNS: Record<string, string> = {
  name: "name", tokenDigest: "token_digest", expiresAt: "expires_at", revokedAt: "revoked_at",
};

/** Postgres store for aic.shared_reports (see supabase/migrations/20261221120000_shared_reports.sql). */
export const pgShareRepository: ShareRepository = {
  async insert(r) {
    await withTransaction(r.creatorId, (c) => c.query(
      `insert into aic.shared_reports (id, name, mode, token_digest, settings, creator_id, expires_at, snapshot)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [r.id, r.name, r.mode, r.tokenDigest, JSON.stringify(r.settings), r.creatorId, r.expiresAt, r.snapshot ? JSON.stringify(r.snapshot) : null],
    ));
  },
  async byDigest(digest) {
    const rows = await dbQuery<Row>("select * from aic.shared_reports where token_digest = $1", [digest]);
    return rows[0] ? toRecord(rows[0]) : null;
  },
  async byId(id) {
    const rows = await dbQuery<Row>("select * from aic.shared_reports where id = $1", [id]);
    return rows[0] ? toRecord(rows[0]) : null;
  },
  async list(creatorId) {
    // The list never needs the snapshot body.
    const rows = creatorId === "ALL"
      ? await dbQuery<Row>(`select ${LIST_COLUMNS} from aic.shared_reports order by created_at desc`)
      : await dbQuery<Row>(`select ${LIST_COLUMNS} from aic.shared_reports where creator_id = $1 order by created_at desc`, [creatorId]);
    return rows.map(toRecord);
  },
  async update(id, patch) {
    const sets: string[] = [], values: unknown[] = [id];
    for (const [key, value] of Object.entries(patch)) {
      const column = COLUMNS[key];
      if (!column) throw new Error(`Cannot update ${key}.`);
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    }
    if (!sets.length) return;
    await withTransaction("share:manage", (c) => c.query(`update aic.shared_reports set ${sets.join(", ")} where id = $1`, values));
  },
  async recordView(id, at) {
    await withTransaction(`share:${id}`, (c) => c.query(
      `update aic.shared_reports set view_count = view_count + 1, first_viewed_at = coalesce(first_viewed_at, $2), last_viewed_at = $2 where id = $1`,
      [id, at],
    ));
  },
};
