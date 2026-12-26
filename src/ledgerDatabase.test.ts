// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { LedgerChangedError, saveLedger, type Query } from "../api/_lib/ledgerDatabase";
import { applyMutationCommand, readWorkspace } from "../api/_lib/workspace";
// @ts-expect-error A plain script, without types.
import { run } from "../scripts/ledger-database.mjs";
import { applyFinancialMutation } from "./domain";
import { seedState } from "./seed";
import type { AppState, MutationCommand, Settlement, WorkspaceEnvelopeV3 } from "./types";

const blob = await vi.hoisted(async () => (await import("./testing/blobFake")).createLedgerFake());
vi.mock("@vercel/blob", () => blob.module);
vi.mock("../api/_lib/auth.js", () => ({ clerkClient: () => ({ users: {} }) }));

const PORT = 54_829;
let database: PGlite;
let server: PGLiteSocketServer;
let client: InstanceType<typeof pg.Client>;
const query: Query = (sql, values) => client.query(sql, values);
const tool = (command: string, options = {}) => run(command, { query, store: blob.module, token: "synthetic", ...options });

const payment = (id: string, amount = 500): MutationCommand => ({
  id: `change-${id}`, baseRevision: 0, createdAt: 1,
  mutation: { type: "addSettlement", settlement: { id, fromId: "me", toId: "person-sam", amount, date: "2030-06-01", groupId: "group-coast", createdAt: 1 } as Settlement },
} as MutationCommand);
const history = async () => (await query("select revision, change_id, kind, person_id, saved_at, detail from fairshare.changes order by revision")).rows;

beforeAll(async () => {
  database = await PGlite.create();
  server = new PGLiteSocketServer({ db: database, port: PORT, host: "127.0.0.1", maxConnections: 5 });
  await server.start();
  const connectionString = `postgres://postgres:postgres@127.0.0.1:${PORT}/postgres`;
  vi.stubEnv("DATABASE_URL", connectionString);
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "synthetic");
  client = new pg.Client({ connectionString });
  await client.connect();
});
afterAll(async () => {
  await client.end();
  await server.stop();
  await database.close();
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  vi.stubEnv("LEDGER_STORE", "");
  vi.stubEnv("LEDGER_PAUSED", "");
  await query("drop schema if exists fairshare cascade");
  blob.memory.writes = 0;
  blob.memory.etag = "etag-1";
  blob.memory.envelope = {
    version: 3, revision: 7, updatedAt: new Date().toISOString(), ownerPersonId: "me", appliedMutationIds: [], receiptUsageBytes: 0, state: seedState(),
    accountLinks: [{ accountId: "account-me", personId: "me", role: "owner", status: "active", linkedAt: 1 }, { accountId: "account-sam", personId: "person-sam", role: "member", status: "active", linkedAt: 1 }],
  } as WorkspaceEnvelopeV3;
});

/** Copies the ledger over and switches to it, as the notes say to. */
async function move() {
  await tool("prepare", { write: true });
  await tool("copy", { write: true });
  vi.stubEnv("LEDGER_STORE", "postgres");
}

it("keeps using the file until it is told otherwise, even with a database ready", async () => {
  await tool("prepare", { write: true });
  await tool("copy", { write: true });
  await applyMutationCommand("account-me", payment("one"));
  expect(blob.memory.envelope!.revision).toBe(8);
  expect((await history()).length).toBe(1);
});

it("only says what it would do until told to write", async () => {
  await tool("prepare");
  await expect(history()).rejects.toThrow();
  await tool("prepare", { write: true });
  expect(await tool("copy")).toMatchObject({ done: false, database: null, file: { revision: 7 } });
  expect(await history()).toEqual([]);
  expect(await tool("copy", { write: true })).toMatchObject({ done: true, same: true });
  // Running either again harms nothing.
  await tool("prepare", { write: true });
  expect(await tool("copy", { write: true })).toMatchObject({ done: false, same: true });
});

it("saves to the database, leaves the file alone, and can rebuild the ledger from its history", async () => {
  await move();
  await applyMutationCommand("account-me", payment("one"));
  await applyMutationCommand("account-sam", { ...payment("two", 250), mutation: { ...payment("two", 250).mutation, settlement: { id: "two", fromId: "person-sam", toId: "me", amount: 250, date: "2030-06-02", groupId: "group-coast", createdAt: 1 } } } as MutationCommand);
  // Sent twice, as a phone does when it never heard back.
  const saved = await applyMutationCommand("account-me", payment("one"));
  expect(saved.revision).toBe(9);
  expect(blob.memory.writes).toBe(0);
  const rows = await history();
  expect(rows.map((row) => [row.revision, row.kind, row.person_id])).toEqual([[7, "start", null], [8, "addSettlement", "me"], [9, "addSettlement", "person-sam"]]);

  const claimed = (state: AppState) => ({ ...state, people: state.people.map((person) => ["me", "person-sam"].includes(person.id) ? { ...person, claimed: true } : person) });
  const rebuilt = rows.slice(1).reduce((state, row) => {
    const command = row.detail as MutationCommand;
    return applyFinancialMutation(claimed(state), command.mutation, row.person_id as string, Number(row.saved_at), command.id);
  }, (rows[0].detail as WorkspaceEnvelopeV3).state);
  expect(JSON.parse(JSON.stringify(rebuilt))).toEqual((await readWorkspace()).envelope.state);
});

it("saves everything when many people save at the same moment", async () => {
  await move();
  const ids = ["a1", "a2", "a3", "a4"];
  const results = await Promise.allSettled(ids.map((id, index) => applyMutationCommand(index % 2 ? "account-sam" : "account-me", payment(id))));
  // Anyone turned away is told it is busy and sends the same change again.
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") {
      expect(result.reason).toMatchObject({ status: 409, code: "busy" });
      await applyMutationCommand("account-me", payment(ids[index]));
    }
  }
  const { envelope } = await readWorkspace();
  expect(envelope.state.settlements.map((item) => item.id)).toEqual(expect.arrayContaining(ids));
  expect(envelope.revision).toBe(11);
  expect((await history()).length).toBe(5);
});

it("writes neither the ledger nor the history when someone else was first", async () => {
  await move();
  const { envelope } = await readWorkspace();
  await expect(saveLedger({ ...envelope, revision: 7 }, 6, { kind: "addPerson", personId: "me", at: 1 }, query)).rejects.toBeInstanceOf(LedgerChangedError);
  // The history already has revision 7, so this must undo the ledger too.
  await expect(saveLedger({ ...envelope, ownerPersonId: "wrong" }, 7, { kind: "addPerson", personId: "me", at: 1 }, query)).rejects.toThrow();
  expect((await readWorkspace()).envelope).toEqual(envelope);
  expect((await history()).length).toBe(1);
});

it("never lets the history be edited", async () => {
  await move();
  for (const sql of ["update fairshare.changes set kind = 'x'", "delete from fairshare.changes", "truncate fairshare.changes"]) await expect(query(sql)).rejects.toThrow("never edited");
});

it("keeps any text exactly, even characters a database usually refuses", async () => {
  await move();
  const odd = "Açaí \u0000 🏖️ '; drop table x; --";
  const command = payment("odd");
  await applyMutationCommand("account-me", { ...command, mutation: { ...command.mutation, settlement: { ...(command.mutation as { settlement: Settlement }).settlement, notes: odd } } } as unknown as MutationCommand);
  expect(JSON.stringify((await readWorkspace()).envelope)).toContain(JSON.stringify(odd));
});

it("pauses saving in either place, and keeps the change on the phone", async () => {
  vi.stubEnv("LEDGER_PAUSED", "1");
  await expect(applyMutationCommand("account-me", payment("one"))).rejects.toMatchObject({ status: 503 });
  await move();
  await expect(applyMutationCommand("account-me", payment("one"))).rejects.toMatchObject({ status: 503 });
  expect((await readWorkspace()).envelope.revision).toBe(7);
});

it("goes back to the file with everything saved since, and never over something newer", async () => {
  await move();
  await applyMutationCommand("account-me", payment("one"));
  await expect(tool("copy", { write: true })).rejects.toThrow("Add --replace");
  await expect(tool("copy", { write: true, replace: true })).rejects.toThrow("as new as the file");
  expect(await tool("back")).toMatchObject({ done: false });
  expect(blob.memory.envelope!.revision).toBe(7);
  expect(await tool("back", { write: true })).toMatchObject({ done: true, same: true });
  vi.stubEnv("LEDGER_STORE", "");
  await applyMutationCommand("account-me", payment("two"));
  expect(blob.memory.envelope!.revision).toBe(9);
  await expect(tool("back", { write: true })).rejects.toThrow("as new as the database");
  // And over again, keeping the older history.
  expect(await tool("copy", { write: true, replace: true })).toMatchObject({ done: true, same: true });
  expect((await history()).map((row) => row.kind)).toEqual(["start", "addSettlement", "start"]);
});

