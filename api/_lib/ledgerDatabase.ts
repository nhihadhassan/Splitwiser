import type { Pool } from "pg";
import type { MutationCommand, WorkspaceEnvelopeV3 } from "../../src/types.js";
import { HttpError } from "./http.js";

export type Query = (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;

/** What a save did, for the history. */
export type LedgerChange = { kind: string; personId: string; at: number; command?: MutationCommand };

/** Someone else saved first: read again and retry. */
export class LedgerChangedError extends Error {}

/** Off unless it is asked for by name, so adding a database cannot move the ledger by itself. */
export const usesDatabase = () => process.env.LEDGER_STORE?.trim() === "postgres";

let pool: Pool | undefined;

async function connected(): Promise<Query> {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) throw new HttpError(503, "Private financial storage is not configured.");
  if (!pool) {
    // Loaded only here, so the app does not pay for it while the ledger is a file.
    const [{ Pool }, { attachDatabasePool }] = await Promise.all([import("pg"), import("@vercel/functions")]);
    pool ??= new Pool({ connectionString, max: 2, connectionTimeoutMillis: 5_000, query_timeout: 10_000, idleTimeoutMillis: 5_000 });
    pool.on("error", (error) => console.error("A database connection was lost.", error.message));
    attachDatabasePool(pool);
  }
  const ready = pool;
  return (sql, values) => ready.query(sql, values);
}

export async function readLedger(query?: Query): Promise<unknown> {
  const { rows } = await (query ?? await connected())("select envelope from fairshare.ledger");
  return rows[0]?.envelope ?? null;
}

/** The ledger and its history change together or not at all: this is one statement. */
export async function saveLedger(envelope: WorkspaceEnvelopeV3, previousRevision: number, change: LedgerChange, query?: Query): Promise<void> {
  const { rows } = await (query ?? await connected())(
    `with saved as (
       update fairshare.ledger set revision = $1, envelope = $2 where revision = $3 returning revision
     )
     insert into fairshare.changes (revision, change_id, kind, person_id, saved_at, detail)
     select revision, $4, $5, $6, $7, $8 from saved returning revision`,
    [envelope.revision, JSON.stringify(envelope), previousRevision, change.command?.id ?? null, change.kind, change.personId, change.at, JSON.stringify(change.command ?? {})],
  );
  if (!rows.length) throw new LedgerChangedError("The ledger changed first.");
}
