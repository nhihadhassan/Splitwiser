import { beforeEach, describe, expect, it, vi } from "vitest";
import { CloudSyncError, sendMutation } from "./cloud";
import {
  cancelQueuedExpenseCreate,
  clearOfflineAccount,
  countUnsentChanges,
  createCommand,
  flushQueue,
  loadOfflineAccount,
  lockOfflineAccount,
  replayOfflineOutbox,
  saveOfflineAccount,
  updateOfflineQueue,
  type OfflineQueue,
  type QueueChange,
} from "./offline";
import { applyFinancialMutation } from "./domain";
import { seedState } from "./seed";
import { fakeIndexedDB } from "./testing/browser";
import type { AppState, AuthorizedSnapshot, Expense, FinancialMutation, MutationCommand } from "./types";

const ACCOUNT = "user_alex";
let database: ReturnType<typeof fakeIndexedDB>;

beforeEach(() => {
  database = fakeIndexedDB();
  vi.stubGlobal("indexedDB", database);
});

const expense = (id: string): Expense => ({ ...seedState().expenses[0], id, description: id });

/** A device's view plus its queue, building commands the way the store does. */
function device(state: AppState = seedState()) {
  const view = { state, outbox: [] as MutationCommand[] };
  return Object.assign(view, {
    queue(mutation: FinancialMutation) {
      const command = createCommand(view.state, view.outbox, 5, mutation);
      view.state = applyFinancialMutation(view.state, command.mutation, "me", command.createdAt, command.id);
      view.outbox.push(command);
      return command;
    },
  });
}

const store = (...commands: MutationCommand[]) => updateOfflineQueue(ACCOUNT, { add: commands }, 5);
const stored = async () => (await loadOfflineAccount(ACCOUNT))!;
const ids = (commands: Array<{ id: string }>) => commands.map((command) => command.id);

/** Runs the real flush loop against a scripted server. */
async function flush(server: (command: MutationCommand) => void, start?: QueueChange) {
  const sent: MutationCommand[] = [];
  let memory = (await updateOfflineQueue(ACCOUNT, start ?? {}, 5)).queue;
  const commit = async (change: QueueChange) => {
    const result = await updateOfflineQueue(ACCOUNT, change, 5);
    memory = result.queue;
    return result;
  };
  let failure: unknown;
  await flushQueue({
    aborted: () => false,
    online: () => true,
    pending: () => memory.outbox.length,
    revision: () => 5,
    setRevision: () => undefined,
    commit,
    send: async (command) => { server(command); sent.push(command); return {} as AuthorizedSnapshot; },
    load: async () => ({ revision: 5 }) as AuthorizedSnapshot,
    adopt: () => undefined,
  }).catch((error) => { failure = error; });
  return { sent, memory: memory as OfflineQueue, failure };
}

const refuse = (id: string, code: "clash" | "gone" | "closed", status = 409) => (command: MutationCommand) => {
  if (command.id === id) throw new CloudSyncError("Refused.", status, false, code);
};

describe("building commands", () => {
  it("chains offline edits to the change each was built on", () => {
    const phone = device();
    const created = phone.queue({ type: "addExpense", expense: expense("expense-a") });
    const first = phone.queue({ type: "updateExpense", expense: phone.state.expenses.find((item) => item.id === "expense-a")! });
    const second = phone.queue({ type: "deleteExpense", expenseId: "expense-a" });
    expect(first.basedOnChangeId).toBe(created.id);
    expect(second.basedOnChangeId).toBe(first.id);
    expect(first.mutation).not.toHaveProperty("expense.lastChangeId");
  });

  it("keeps the version an edit form was opened on, even if the item has moved on", () => {
    const phone = device();
    const opened = phone.state.expenses[0];
    phone.state = { ...phone.state, expenses: phone.state.expenses.map((item) => item.id === opened.id ? { ...item, lastChangeId: "friend-change" } : item) };
    expect(phone.queue({ type: "updateExpense", expense: opened }).basedOnChangeId).toBe("none");
  });

  it("leaves a friend's version on screen rather than replaying an edit over it", () => {
    const phone = device();
    const mine = phone.queue({ type: "updateExpense", expense: { ...phone.state.expenses[0], description: "Mine" } });
    const theirs = seedState();
    theirs.expenses[0] = { ...theirs.expenses[0], description: "Theirs", lastChangeId: "friend-change" };
    expect(replayOfflineOutbox(theirs, [mine], "me").expenses[0].description).toBe("Theirs");
    expect(() => replayOfflineOutbox({ ...theirs, expenses: [] }, [mine], "me")).not.toThrow();
  });
});

describe("parking a refused change", () => {
  it("does not block the changes behind it, and parks what depends on it", async () => {
    const phone = device();
    const bad = phone.queue({ type: "updateExpense", expense: { ...phone.state.expenses[0], description: "Clashes" } });
    const dependent = phone.queue({ type: "deleteExpense", expenseId: phone.state.expenses[0].id });
    const fine = phone.queue({ type: "addExpense", expense: expense("expense-fine") });
    const strict = phone.queue({ type: "deleteGroup", groupId: "group-cabin" });
    await store(...phone.outbox);
    const { sent } = await flush(refuse(bad.id, "clash"));
    expect(ids(sent)).toEqual([fine.id]);
    const record = await stored();
    expect(record.outbox).toEqual([]);
    expect(record.parked?.map((item) => [item.command.id, item.code, item.dependsOn])).toEqual([
      [bad.id, "clash", undefined],
      [dependent.id, "clash", bad.id],
      [strict.id, "stale", undefined],
    ]);
  });

  it("stops counting a held change in the revision of those behind it", async () => {
    // A server that only compares revisions must not see a held change and a friend's save cancel out.
    const phone = device();
    const bad = phone.queue({ type: "addExpense", expense: expense("expense-bad") });
    phone.queue({ type: "updateExpense", expense: phone.state.expenses[0] });
    await store(...phone.outbox);
    const { queue } = await updateOfflineQueue(ACCOUNT, { park: { id: bad.id, code: "closed", reason: "Closed.", at: 1 } }, 5);
    expect(queue.outbox.map((command) => command.baseRevision)).toEqual([5]);
  });

  it("parks a cost added to a group whose creation was refused", async () => {
    const phone = device();
    const group = phone.queue({ type: "addGroup", group: { id: "group-new", name: "New", type: "trip", memberIds: ["me", "person-sam"], createdAt: 1, simplifyDebts: true } });
    const cost = phone.queue({ type: "addExpense", expense: { ...expense("expense-new"), groupId: "group-new", splits: [{ personId: "me", owes: 1, paid: 2 }, { personId: "person-sam", owes: 1, paid: 0 }], amount: 2 } });
    await store(...phone.outbox);
    await flush(refuse(group.id, "closed"));
    expect((await stored()).parked?.map((item) => item.dependsOn)).toEqual([undefined, group.id]);
    expect(cost.id).toBeTruthy();
  });

  it.each([
    ["a lost connection", new TypeError("Failed to fetch")],
    ["a server fault", new CloudSyncError("Down.", 500)],
    ["a rate limit", new CloudSyncError("Slow down.", 429)],
    ["a busy ledger", new CloudSyncError("Busy.", 409, false, "busy")],
    ["an expired session", new CloudSyncError("Sign in.", 401)],
  ])("keeps the change queued after %s", async (_label, error) => {
    const phone = device();
    phone.queue({ type: "addExpense", expense: expense("expense-a") });
    await store(...phone.outbox);
    const { failure } = await flush(() => { throw error; });
    expect(failure).toBe(error);
    expect((await stored()).outbox).toHaveLength(1);
    expect((await stored()).parked ?? []).toEqual([]);
  });
});

describe("two windows of one account", () => {
  it("never erases the other window's queue with an empty one", async () => {
    const phone = device();
    phone.queue({ type: "addExpense", expense: expense("expense-a") });
    await store(...phone.outbox);
    await saveOfflineAccount({ accountId: ACCOUNT, revision: 6, state: seedState(), updatedAt: 1 });
    await updateOfflineQueue(ACCOUNT, {}, 6);
    await lockOfflineAccount(ACCOUNT);
    expect(ids((await stored()).outbox)).toEqual(ids(phone.outbox));
  });

  it("merges both windows' changes", async () => {
    const one = device().queue({ type: "addExpense", expense: expense("expense-a") });
    const two = device().queue({ type: "addExpense", expense: expense("expense-b") });
    await Promise.all([store(one), store(two)]);
    expect(ids((await stored()).outbox)).toEqual([one.id, two.id]);
  });

  it("does not bring back what another window sent or discarded", async () => {
    const one = device().queue({ type: "addExpense", expense: expense("expense-a") });
    const two = device().queue({ type: "addExpense", expense: expense("expense-b") });
    await store(one, two);
    await updateOfflineQueue(ACCOUNT, { remove: [one.id] }, 5);
    // The stale window still holds both in memory: it claims, parks and saves.
    await updateOfflineQueue(ACCOUNT, { claim: true }, 5);
    await updateOfflineQueue(ACCOUNT, { park: { id: one.id, code: "clash", reason: "Late.", at: 1 } }, 5);
    await updateOfflineQueue(ACCOUNT, { requeue: { from: [one.id], commands: [one] } }, 5);
    await saveOfflineAccount({ accountId: ACCOUNT, revision: 5, state: seedState(), updatedAt: 1 });
    expect(ids((await stored()).outbox)).toEqual([two.id]);
    expect((await stored()).parked ?? []).toEqual([]);
  });

  it("undoes a queued cost and its edits, but not once any window has started sending it", async () => {
    const phone = device();
    const created = phone.queue({ type: "addExpense", expense: expense("expense-a") });
    const edit = phone.queue({ type: "deleteExpense", expenseId: "expense-a" });
    const strict = phone.queue({ type: "deleteGroup", groupId: "group-cabin" });
    await store(...phone.outbox);
    const undone = await updateOfflineQueue(ACCOUNT, { undo: created.id }, 5);
    expect(undone.removed).toEqual([created.id, edit.id]);
    expect(undone.queue.outbox).toEqual([{ ...strict, baseRevision: 5, after: [] }]);

    const next = device().queue({ type: "addExpense", expense: expense("expense-b") });
    await updateOfflineQueue(ACCOUNT, { remove: [strict.id], add: [] }, 5);
    await store(next);
    await updateOfflineQueue(ACCOUNT, { claim: true }, 5);
    expect((await updateOfflineQueue(ACCOUNT, { undo: next.id }, 5)).removed).toEqual([]);
  });

  it("keeps renumbering old queued commands the way it did", () => {
    const item = expense("expense-a");
    const legacy: MutationCommand[] = [
      { id: "queued-create", baseRevision: 8, createdAt: 1, mutation: { type: "addExpense", expense: item } },
      { id: "queued-later", baseRevision: 9, createdAt: 2, mutation: { type: "deleteExpense", expenseId: "other" } },
    ];
    expect(cancelQueuedExpenseCreate(legacy, "queued-create").commands).toEqual([{ ...legacy[1], baseRevision: 8 }]);
  });
});

describe("storage", () => {
  it("opens a record saved by the previous version and parks its stale deletes behind a refusal", async () => {
    const legacy: MutationCommand[] = [
      { id: "legacy-edit-command", baseRevision: 5, createdAt: 1, mutation: { type: "updateExpense", expense: seedState().expenses[0] } },
      { id: "legacy-delete-group", baseRevision: 6, createdAt: 2, mutation: { type: "deleteGroup", groupId: "group-coast" } },
    ];
    database.rows.set(ACCOUNT, { accountId: ACCOUNT, revision: 5, outbox: legacy, updatedAt: 1 });
    expect((await stored()).outbox).toEqual(legacy);
    const { sent } = await flush(refuse("legacy-edit-command", "gone", 404));
    expect(sent).toEqual([]);
    expect((await stored()).parked?.map((item) => item.code)).toEqual(["gone", "stale"]);
  });

  it("counts held changes as unsent, keeps them through a lock, and clears them on sign-out", async () => {
    const one = device().queue({ type: "addExpense", expense: expense("expense-a") });
    await store(one);
    await updateOfflineQueue(ACCOUNT, { park: { id: one.id, code: "closed", reason: "Closed.", at: 1 } }, 5);
    await lockOfflineAccount(ACCOUNT);
    expect((await stored()).parked).toHaveLength(1);
    expect(await countUnsentChanges()).toBe(1);
    // The previous version replaces the account record; held changes live beside it.
    database.rows.set(ACCOUNT, { accountId: ACCOUNT, revision: 5, outbox: [], updatedAt: 2 });
    expect((await stored()).parked).toHaveLength(1);
    await clearOfflineAccount(ACCOUNT);
    expect(database.rows.size).toBe(0);
  });
});

describe("a busy ledger", () => {
  const command: MutationCommand = { id: "command-busy-test", baseRevision: 1, createdAt: 1, mutation: { type: "deleteExpense", expenseId: "x" } };
  const busy = () => Response.json({ error: "Busy.", code: "busy" }, { status: 409 });

  it("is retried automatically", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(busy()).mockResolvedValueOnce(Response.json({ revision: 2 }));
    vi.stubGlobal("fetch", fetch);
    await expect(sendMutation(async () => "token", command)).resolves.toEqual({ revision: 2 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("gives up after a limit, without treating it as a refusal", async () => {
    const fetch = vi.fn(async () => busy());
    vi.stubGlobal("fetch", fetch);
    await expect(sendMutation(async () => "token", command)).rejects.toMatchObject({ code: "busy" });
    expect(fetch).toHaveBeenCalledTimes(4);
  }, 10_000);
});

describe("a group form left open", () => {
  it("is checked against the version it was opened on, not the one on screen when saved", () => {
    const phone = device();
    const opened = phone.state.groups[0];
    const renamed = phone.queue({ type: "updateGroup", group: { ...opened, name: "Renamed elsewhere" } });
    expect(phone.state.groups[0].lastChangeId).toBe(renamed.id);
    const stale = phone.queue({ type: "updateGroup", group: { ...opened, name: "Stale form", lastChangeId: opened.lastChangeId ?? "none" } });
    expect(stale.basedOnChangeId).toBe("none");
  });
});
