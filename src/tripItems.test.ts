/* Stays, places, tasks and votes, through the real server functions. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyFinancialMutation, MAX_TRIP_ITEMS } from "./domain";
import { createCommand, onlyMarks, replayOfflineOutbox, updateOfflineQueue } from "./offline";
import { seedState } from "./seed";
import { fakeIndexedDB } from "./testing/browser";
import type { FinancialMutation, MutationCommand, TripItem, WorkspaceEnvelopeV3 } from "./types";

const fake = await vi.hoisted(async () => (await import("./testing/blobFake")).createLedgerFake());
vi.mock("@vercel/blob", () => fake.module);
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn(() => ({ users: { getUser: vi.fn() } })) }));
const { applyMutationCommand } = await import("../api/_lib/workspace.js");
const { authorizedSnapshot, sessionFor } = await import("../api/_lib/authorization.js");

const OWNER = "account-owner";
const SAM = "account-sam";
const JULES = "account-jules";
const envelope = () => fake.memory.envelope as WorkspaceEnvelopeV3;
const items = () => envelope().state.tripItems ?? [];
const seen = (account: string) => authorizedSnapshot(envelope(), sessionFor(envelope(), account)).state.tripItems ?? [];
let counter = 0;

const place = (id: string, extra: Partial<TripItem> = {}): TripItem => ({
  id, groupId: "group-coast", kind: "place", title: id, votes: [], doneBy: [], createdBy: "me", createdAt: 1, ...extra,
});
function send(account: string, mutation: FinancialMutation, extra: Partial<MutationCommand> = {}) {
  counter += 1;
  return applyMutationCommand(account, { id: `command-${counter}-abcdefgh`, baseRevision: 0, createdAt: counter, mutation, ...extra });
}
const add = (account: string, ...added: TripItem[]) => send(account, { type: "addTripItems", items: added });
const mark = (account: string, itemId: string, on = true, groupId = "group-coast", kind: "vote" | "done" = "vote") =>
  send(account, { type: "setTripMarks", groupId, marks: [{ itemId, mark: kind, on }] });

beforeEach(() => {
  vi.stubGlobal("indexedDB", fakeIndexedDB());
  fake.memory.envelope = {
    version: 3, revision: 0, updatedAt: "2030-01-01T00:00:00.000Z", ownerPersonId: "me",
    accountLinks: [
      { accountId: OWNER, personId: "me", role: "owner", status: "active", linkedAt: 1 },
      { accountId: SAM, personId: "person-sam", role: "member", status: "active", linkedAt: 2 },
      { accountId: JULES, personId: "person-jules", role: "member", status: "active", linkedAt: 3 },
    ],
    appliedMutationIds: [], receiptUsageBytes: 0, state: seedState(),
  };
  fake.memory.etag = "etag-1";
  fake.memory.writes = 0;
  process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN = "synthetic-test-token";
});

describe("who may see and change them", () => {
  // Jules is not in the cabin group.
  beforeEach(async () => { await add(SAM, place("secret", { groupId: "group-cabin", address: "Private road 1" })); });

  it("never sends an item to someone outside its group", () => {
    expect(seen(SAM).map((item) => item.id)).toEqual(["secret"]);
    expect(seen(JULES)).toEqual([]);
    expect(JSON.stringify(authorizedSnapshot(envelope(), sessionFor(envelope(), JULES)))).not.toContain("Private road");
  });

  it("refuses every change from outside the group", async () => {
    const before = structuredClone(items());
    const based = { basedOnChangeId: items()[0].lastChangeId };
    await expect(add(JULES, place("mine", { groupId: "group-cabin" }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(add(JULES, place("ok"), place("mine", { groupId: "group-cabin" }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(send(JULES, { type: "updateTripItem", item: { ...items()[0], title: "Taken" } }, based)).rejects.toMatchObject({ code: "forbidden" });
    // Claiming it belongs to a group they are in changes nothing.
    await expect(send(JULES, { type: "updateTripItem", item: { ...items()[0], groupId: "group-coast" } }, based)).rejects.toMatchObject({ code: "forbidden" });
    await expect(send(JULES, { type: "deleteTripItem", itemId: "secret" }, based)).rejects.toMatchObject({ code: "forbidden" });
    await expect(mark(JULES, "secret", true, "group-cabin")).rejects.toMatchObject({ code: "forbidden" });
    expect(items()).toEqual(before);
  });

  it("does nothing to another group's item named in a vote, and says nothing about it", async () => {
    await mark(JULES, "secret", true, "group-coast");
    expect(items()[0].votes).toEqual(["person-sam"]);
  });

  it("is read-only once the group is closed", async () => {
    await expect(add(JULES, place("late", { groupId: "group-city" }))).rejects.toMatchObject({ code: "closed" });
    await expect(add(OWNER, place("late", { groupId: "group-city" }))).rejects.toMatchObject({ code: "closed" });
    await expect(mark(JULES, "late", true, "group-city")).rejects.toMatchObject({ code: "closed" });
  });
});

describe("saving", () => {
  it("records who really added it and ignores votes sent for others", async () => {
    await add(SAM, place("beach", { votes: ["me", "person-jules"], doneBy: ["me"], createdBy: "me", lastChangeId: "fake" }));
    expect(items()[0]).toMatchObject({ createdBy: "person-sam", votes: ["person-sam"], doneBy: [] });
    expect(items()[0].lastChangeId).toMatch(/^command-/);
  });

  it("stores only the fields it knows", async () => {
    await add(SAM, { ...place("beach", { endDate: "2030-06-07" }), surprise: "x" } as TripItem);
    expect(items()[0]).not.toHaveProperty("surprise");
    expect(items()[0]).not.toHaveProperty("endDate");
  });

  it.each([
    ["a link that runs code", { url: "javascript:alert(1)" }],
    ["a link with a password in it", { url: "https://a:b@example.org/" }],
    ["half a map position", { lat: -22 }],
    ["an impossible position", { lat: -122, lng: 10 }],
    ["an impossible date", { date: "2030-02-31" }],
    ["a stay that ends before it starts", { kind: "stay" as const, date: "2030-06-07", endDate: "2030-06-05" }],
    ["a price of zero", { priceMinor: 0 }],
    ["part of a cent", { priceMinor: 10.5 }],
    ["an unknown kind", { kind: "secret" as "place" }],
    ["no name", { title: "  " }],
    ["a very long note", { notes: "a".repeat(2_001) }],
  ])("refuses %s", async (_what, extra) => {
    await expect(add(SAM, place("bad", extra))).rejects.toMatchObject({ status: 400 });
    expect(items()).toEqual([]);
  });

  it("asks when two people edited the same place, and votes never cause that", async () => {
    await add(SAM, place("beach"));
    const { lastChangeId } = items()[0];
    await mark(OWNER, "beach");
    await mark(JULES, "beach");
    await send(SAM, { type: "updateTripItem", item: { ...items()[0], title: "Quiet beach", votes: [] } }, { basedOnChangeId: lastChangeId });
    expect(items()[0]).toMatchObject({ title: "Quiet beach", votes: ["person-sam", "me", "person-jules"] });
    await expect(send(JULES, { type: "updateTripItem", item: { ...items()[0], title: "Loud beach" } }, { basedOnChangeId: lastChangeId })).rejects.toMatchObject({ code: "clash" });
  });

  it("changes only the sender's own vote, however often it is sent", async () => {
    await add(SAM, place("beach"));
    await mark(OWNER, "beach");
    await mark(OWNER, "beach");
    await mark(JULES, "beach", false);
    expect(items()[0].votes).toEqual(["person-sam", "me"]);
    await mark(SAM, "beach", false);
    expect(items()[0].votes).toEqual(["me"]);
  });

  it("goes with the group, and leaves other groups alone", async () => {
    await add(SAM, place("coast"), place("cabin", { groupId: "group-cabin" }));
    await send(OWNER, { type: "deleteGroup", groupId: "group-coast" }, { baseRevision: envelope().revision });
    expect(items().map((item) => item.id)).toEqual(["cabin"]);
  });

  it("keeps a cost when the place it came from is gone", async () => {
    await add(SAM, place("beach"));
    const expense = { ...seedState().expenses[0], id: "expense-tent", tripItemId: "beach" };
    await send(SAM, { type: "addExpense", expense });
    await send(SAM, { type: "deleteTripItem", itemId: "beach" }, { basedOnChangeId: items()[0].lastChangeId });
    expect(items()).toEqual([]);
    expect(envelope().state.expenses.find((item) => item.id === "expense-tent")?.amount).toBe(expense.amount);
  });

  it("has a limit", () => {
    const many = Array.from({ length: MAX_TRIP_ITEMS + 1 }, (_, index) => place(`place-${index}`));
    expect(() => applyFinancialMutation(seedState(), { type: "addTripItems", items: many }, "me")).toThrow(/300/);
  });
});

describe("waiting on the phone", () => {
  const queue = async (...mutations: FinancialMutation[]) => {
    let state = seedState();
    let outbox: MutationCommand[] = [];
    for (const mutation of mutations) {
      const command = createCommand(state, outbox, 5, mutation);
      state = applyFinancialMutation(state, command.mutation, "me", command.createdAt, command.id);
      outbox = (await updateOfflineQueue(OWNER, { add: [command] }, 5)).queue.outbox;
    }
    return { state, outbox };
  };
  const vote = (itemId: string, on = true): FinancialMutation => ({ type: "setTripMarks", groupId: "group-coast", marks: [{ itemId, mark: "vote", on }] });

  it("sends a run of votes as one save, with the last tap winning", async () => {
    const { state, outbox } = await queue({ type: "addTripItems", items: [place("a"), place("b")] }, vote("a", false), vote("b", false), vote("a", true));
    expect(outbox).toHaveLength(2);
    expect(outbox[1].mutation).toMatchObject({ marks: [{ itemId: "a", on: true }, { itemId: "b", on: false }] });
    expect(replayOfflineOutbox(seedState(), outbox, "me").tripItems?.map((item) => item.votes)).toEqual(state.tripItems?.map((item) => item.votes));
    expect(onlyMarks(outbox)).toBe(false);
    expect(onlyMarks(outbox.slice(1))).toBe(true);
    expect(onlyMarks([])).toBe(false);
  });

  it("never adds to votes that are already on their way", async () => {
    await queue(vote("a"));
    await updateOfflineQueue(OWNER, { claim: true }, 5);
    const { queue: later } = await updateOfflineQueue(OWNER, { add: [createCommand(seedState(), [], 5, vote("b"))] }, 5);
    expect(later.outbox).toHaveLength(2);
  });

  it("does not hold votes back when a new place was refused", async () => {
    const { outbox } = await queue({ type: "addTripItems", items: [place("a")] }, vote("a"));
    const { queue: after } = await updateOfflineQueue(OWNER, { park: { id: outbox[0].id, code: "invalid", reason: "No.", at: 1 } }, 5);
    expect(after.parked).toHaveLength(1);
    expect(after.outbox).toHaveLength(1);
  });

  it("holds an edit back together with the place it belongs to", async () => {
    const { outbox } = await queue({ type: "addTripItems", items: [place("a")] });
    const state = replayOfflineOutbox(seedState(), outbox, "me");
    const edit = createCommand(state, outbox, 5, { type: "updateTripItem", item: { ...state.tripItems![0], title: "Better" } });
    expect(edit.basedOnChangeId).toBe(outbox[0].id);
    await updateOfflineQueue(OWNER, { add: [edit] }, 5);
    const { queue: after } = await updateOfflineQueue(OWNER, { park: { id: outbox[0].id, code: "invalid", reason: "No.", at: 1 } }, 5);
    expect(after.parked).toHaveLength(2);
  });
});
