/* Five people, real server functions, in-memory ledger and browser storage. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CloudSyncError } from "./cloud";
import { applyFinancialMutation } from "./domain";
import { createCommand, flushQueue, loadOfflineAccount, replayOfflineOutbox, updateOfflineQueue, type OfflineQueue, type QueueChange } from "./offline";
import { seedState } from "./seed";
import { fakeIndexedDB } from "./testing/browser";
import type { AppState, AuthorizedSnapshot, Expense, FinancialMutation, MutationCommand, WorkspaceEnvelopeV3 } from "./types";
import { buildLedger } from "./utils/balances";

const fake = await vi.hoisted(async () => (await import("./testing/blobFake")).createLedgerFake());
vi.mock("@vercel/blob", () => fake.module);
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn(() => ({ users: { getUser: vi.fn() } })) }));

const { applyMutationCommand, readWorkspace } = await import("../api/_lib/workspace.js");
const { authorizedSnapshot, sessionFor } = await import("../api/_lib/authorization.js");
const { HttpError } = await import("../api/_lib/http.js");

const PEOPLE = ["me", "person-1", "person-2", "person-3", "person-4"];
const GROUP = "group-trip";
const accountOf = (personId: string) => `account-${personId}`;

function ledger(): WorkspaceEnvelopeV3 {
  const seed = seedState();
  return {
    version: 3, revision: 0, updatedAt: "2027-01-01T00:00:00.000Z", ownerPersonId: "me",
    accountLinks: PEOPLE.map((personId) => ({ accountId: accountOf(personId), personId, role: personId === "me" ? "owner" as const : "member" as const, status: "active" as const, linkedAt: 1 })),
    appliedMutationIds: [], receiptUsageBytes: 0,
    state: {
      ...seed,
      people: PEOPLE.map((id) => ({ id, name: id, color: "#000" })),
      groups: [{ id: GROUP, name: "Trip", type: "trip", memberIds: PEOPLE, createdAt: 1, simplifyDebts: true, homeCurrency: "CAD" }],
      expenses: [], settlements: [], financialActivity: [],
      reconciliation: { ...seed.reconciliation, workspace: undefined },
    },
  };
}

function random(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let mixed = value;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Phone = { account: string; personId: string; view: AppState; revision: number; queue: OfflineQueue; online: boolean };

async function snapshotFor(account: string): Promise<AuthorizedSnapshot> {
  const { envelope } = await readWorkspace();
  return structuredClone(authorizedSnapshot(envelope, sessionFor(envelope, account)));
}

async function simulate(seed: number) {
  const chance = random(seed);
  const pick = <T,>(items: T[]) => items[Math.floor(chance() * items.length)];
  const commit = (phone: Phone) => async (change: QueueChange) => {
    const result = await updateOfflineQueue(phone.account, change, phone.revision);
    phone.queue = result.queue;
    return result;
  };
  const adopt = (phone: Phone, snapshot: AuthorizedSnapshot) => {
    phone.revision = snapshot.revision;
    phone.view = replayOfflineOutbox(snapshot.state, phone.queue.outbox, phone.personId);
  };
  let lost = 0;

  async function sync(phone: Phone, lossRate: number) {
    try {
      adopt(phone, await snapshotFor(phone.account));
      await flushQueue({
        aborted: () => false,
        online: () => true,
        pending: () => phone.queue.outbox.length,
        revision: () => phone.revision,
        setRevision: (revision) => { phone.revision = revision; },
        commit: commit(phone),
        load: () => snapshotFor(phone.account),
        adopt: (snapshot) => adopt(phone, snapshot),
        send: async (command: MutationCommand) => {
          if (chance() < lossRate / 2) throw new TypeError("The request never arrived.");
          try {
            await applyMutationCommand(phone.account, structuredClone(command));
          } catch (error) {
            if (error instanceof HttpError) throw new CloudSyncError(error.message, error.status, false, error.code);
            throw error;
          }
          if (chance() < lossRate / 2) { lost += 1; throw new TypeError("The reply was lost."); }
          return snapshotFor(phone.account);
        },
      });
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
  }

  const phones: Phone[] = [];
  for (const personId of PEOPLE) {
    const phone: Phone = { account: accountOf(personId), personId, view: seedState(), revision: 0, queue: { outbox: [], parked: [], attempted: [] }, online: true };
    adopt(phone, await snapshotFor(phone.account));
    phones.push(phone);
  }

  const made: MutationCommand[] = [];
  let item = 0;
  const cost = (id: string): Expense => {
    const amount = 1 + Math.floor(chance() * 50_000);
    const base = Math.floor(amount / PEOPLE.length);
    const payer = pick(PEOPLE);
    return {
      id, description: id, amount, category: "food", date: "2027-01-08", groupId: GROUP, splitMethod: "equally",
      splits: PEOPLE.map((personId, index) => ({ personId, owes: base + (index < amount % PEOPLE.length ? 1 : 0), paid: personId === payer ? amount : 0 })),
      createdAt: 1, createdBy: "me",
    };
  };

  while (made.length < 200) {
    const phone = pick(phones);
    if (chance() < 0.08) phone.online = !phone.online;
    const roll = chance();
    const existing = phone.view.expenses.length ? pick(phone.view.expenses) : null;
    let mutation: FinancialMutation;
    if (roll < 0.35 || !existing) mutation = { type: "addExpense", expense: cost(`expense-${item += 1}`) };
    else if (roll < 0.65) mutation = { type: "updateExpense", expense: { ...existing, ...cost(existing.id), lastChangeId: existing.lastChangeId } };
    else if (roll < 0.8) mutation = { type: "deleteExpense", expenseId: existing.id };
    else if (roll < 0.9) mutation = { type: "addSettlement", settlement: { id: `payment-${item += 1}`, fromId: phone.personId, toId: pick(PEOPLE.filter((id) => id !== phone.personId)), amount: 1 + Math.floor(chance() * 1_000), date: "2027-01-09", groupId: GROUP, createdAt: 1, createdBy: "me" } };
    else if (phone.view.settlements.length) mutation = { type: "deleteSettlement", settlementId: pick(phone.view.settlements).id };
    else continue;

    const command = createCommand(phone.view, phone.queue.outbox, phone.revision, mutation);
    phone.view = applyFinancialMutation(phone.view, command.mutation, phone.personId, command.createdAt, command.id);
    await commit(phone)({ add: [command] });
    made.push(command);
    if (phone.online && chance() < 0.5) await sync(phone, 0.1);
  }

  // Everyone reconnects, in a random order, over a connection that now holds.
  for (const phone of [...phones].sort(() => chance() - 0.5)) await sync(phone, 0);
  for (const phone of phones) await sync(phone, 0);

  return { phones, made, lost };
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", fakeIndexedDB());
  process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN = "synthetic-test-token";
});

describe("five phones editing on and off line", () => {
  it.each([1, 7, 42, 2027, 90210])("applies each change once or holds it back (seed %i)", async (seed) => {
    fake.memory.envelope = ledger();
    fake.memory.etag = "etag-1";
    fake.memory.writes = 0;
    try {
      const { phones, made, lost } = await simulate(seed);
      const server = fake.memory.envelope as WorkspaceEnvelopeV3;
      const applied = server.appliedMutationIds;
      const held: string[] = [];
      for (const phone of phones) {
        const record = await loadOfflineAccount(phone.account);
        expect(record?.outbox ?? []).toEqual([]);
        held.push(...(record?.parked ?? []).map((entry) => entry.command.id));
      }

      expect(new Set(applied).size).toBe(applied.length);
      expect(fake.memory.writes).toBe(applied.length);
      expect([...applied, ...held].sort()).toEqual(made.map((command) => command.id).sort());
      expect(held.length).toBeGreaterThan(0);
      expect(lost).toBeGreaterThan(0);

      const balances = (state: AppState) => [...buildLedger(state, { groupId: GROUP })].map(([id, value]) => [id, JSON.stringify(value instanceof Map ? [...value].sort() : value)]).sort();
      for (const phone of phones) {
        for (const collection of ["groups", "expenses", "settlements"] as const) expect(phone.view[collection]).toEqual(server.state[collection]);
        expect(balances(phone.view)).toEqual(balances(server.state));
      }
      for (const expense of server.state.expenses) {
        expect(expense.splits.reduce((sum, split) => sum + split.paid, 0)).toBe(expense.amount);
        expect(expense.splits.reduce((sum, split) => sum + split.owes, 0)).toBe(expense.amount);
      }
    } catch (error) {
      console.error(`Sync simulation failed with seed ${seed}.`);
      throw error;
    }
  });
});
