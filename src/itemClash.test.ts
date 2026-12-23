import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyFinancialMutation } from "./domain";
import { seedState } from "./seed";
import type { Expense, FinancialMutation, MutationCommand, WorkspaceEnvelopeV3 } from "./types";

const fake = await vi.hoisted(async () => (await import("./testing/blobFake")).createLedgerFake());
vi.mock("@vercel/blob", () => fake.module);
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn(() => ({ users: { getUser: vi.fn() } })) }));

const { applyMutationCommand } = await import("../api/_lib/workspace.js");
const { authorizeMutation, authorizedSnapshot, sessionFor } = await import("../api/_lib/authorization.js");
const { errorResponse } = await import("../api/_lib/http.js");

const OWNER = "account-owner";
const SAM = "account-sam";
const envelope = () => fake.memory.envelope as WorkspaceEnvelopeV3;
let counter = 0;

function command(mutation: FinancialMutation, extra: Partial<MutationCommand> = {}): MutationCommand {
  counter += 1;
  return { id: `command-${counter}-abcdefgh`, baseRevision: envelope().revision, createdAt: 1_804_000_000_000 + counter, mutation, ...extra };
}

function expense(id: string, description = id): Expense {
  return {
    id, description, amount: 1_000, category: "food", date: "2027-03-01", groupId: "group-coast", splitMethod: "equally",
    splits: [{ personId: "me", owes: 500, paid: 1_000 }, { personId: "person-sam", owes: 500, paid: 0 }],
    createdAt: 1_804_000_000_000, createdBy: "me",
  };
}

const stored = (id: string) => envelope().state.expenses.find((item) => item.id === id);
const add = (id: string, extra: Partial<MutationCommand> = {}) => command({ type: "addExpense", expense: expense(id) }, extra);
const edit = (id: string, description: string, basedOnChangeId?: string, extra: Partial<MutationCommand> = {}) =>
  command({ type: "updateExpense", expense: { ...(stored(id) ?? expense(id)), description } }, { basedOnChangeId, ...extra });

beforeEach(() => {
  fake.memory.envelope = {
    version: 3, revision: 0, updatedAt: "2027-01-01T00:00:00.000Z", ownerPersonId: "me",
    accountLinks: [
      { accountId: OWNER, personId: "me", role: "owner", status: "active", linkedAt: 1 },
      { accountId: SAM, personId: "person-sam", role: "member", status: "active", linkedAt: 2 },
    ],
    appliedMutationIds: [], receiptUsageBytes: 0, state: seedState(),
  };
  fake.memory.etag = "etag-1";
  fake.memory.reads = 0;
  fake.memory.writes = 0;
  process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN = "synthetic-test-token";
});

describe("saving at the same time", () => {
  it("saves two different costs added from the same revision", async () => {
    const first = add("expense-first");
    const second = add("expense-second");
    await applyMutationCommand(OWNER, first);
    await applyMutationCommand(SAM, second);
    expect(stored("expense-first")?.lastChangeId).toBe(first.id);
    expect(stored("expense-second")?.lastChangeId).toBe(second.id);
  });

  it("reads once and writes once per save", async () => {
    await applyMutationCommand(OWNER, add("expense-first"));
    expect(fake.memory).toMatchObject({ reads: 1, writes: 1 });
  });

  it("refuses the second edit of one item as a clash and keeps the first", async () => {
    const created = add("expense-a");
    await applyMutationCommand(OWNER, created);
    const mine = edit("expense-a", "Mine", created.id);
    const theirs = edit("expense-a", "Theirs", created.id);
    await applyMutationCommand(OWNER, mine);
    await expect(applyMutationCommand(SAM, theirs)).rejects.toMatchObject({ status: 409, code: "clash" });
    expect(stored("expense-a")).toMatchObject({ description: "Mine", lastChangeId: mine.id });
  });

  it("accepts \"none\" only for an item that predates change ids", async () => {
    await applyMutationCommand(OWNER, edit("expense-coast-lodge", "First", "none"));
    await expect(applyMutationCommand(OWNER, edit("expense-coast-lodge", "Second", "none"))).rejects.toMatchObject({ code: "clash" });
  });

  it("refuses neither of two offline edits silently: both clash after someone else edits", async () => {
    const created = add("expense-a");
    await applyMutationCommand(OWNER, created);
    const one = edit("expense-a", "Offline one", created.id);
    const two = edit("expense-a", "Offline two", one.id);
    await applyMutationCommand(SAM, edit("expense-a", "Online", created.id));
    await expect(applyMutationCommand(OWNER, one)).rejects.toMatchObject({ code: "clash" });
    await expect(applyMutationCommand(OWNER, two)).rejects.toMatchObject({ code: "clash" });
    expect(stored("expense-a")?.description).toBe("Online");
  });

  it("answers a repeated command before any clash check", async () => {
    const created = add("expense-a");
    await applyMutationCommand(OWNER, created);
    const mine = edit("expense-a", "Mine", created.id);
    await applyMutationCommand(OWNER, mine);
    await applyMutationCommand(SAM, edit("expense-a", "Later", mine.id));
    await applyMutationCommand(OWNER, mine);
    expect(stored("expense-a")?.description).toBe("Later");
  });

  it("refuses a delete of an item someone else changed, and reports one already gone", async () => {
    const created = add("expense-a");
    await applyMutationCommand(OWNER, created);
    await applyMutationCommand(SAM, edit("expense-a", "Changed", created.id));
    await expect(applyMutationCommand(OWNER, command({ type: "deleteExpense", expenseId: "expense-a" }, { basedOnChangeId: created.id })))
      .rejects.toMatchObject({ code: "clash" });
    await expect(applyMutationCommand(OWNER, command({ type: "deleteExpense", expenseId: "expense-nowhere" }, { basedOnChangeId: "none" })))
      .rejects.toMatchObject({ status: 404, code: "gone" });
  });

  it.each<[string, () => FinancialMutation]>([
    ["cost", () => ({ type: "addExpense", expense: { ...expense("expense-coast-lodge", "Overwrite") } })],
    ["payment", () => ({ type: "addSettlement", settlement: { ...envelope().state.settlements[0], amount: 1 } })],
    ["person", () => ({ type: "addPerson", person: { id: "person-sam", name: "Other", color: "#000" } })],
    ["group", () => ({ type: "addGroup", group: { ...envelope().state.groups[0], name: "Other" } })],
  ])("refuses to add a %s whose id already exists", async (_kind, mutation) => {
    const before = JSON.stringify(envelope().state);
    await expect(applyMutationCommand(OWNER, command(mutation()))).rejects.toMatchObject({ code: "invalid" });
    expect(JSON.stringify(envelope().state)).toBe(before);
  });

  it("ignores a change id sent in the payload", async () => {
    const forged = command({ type: "addExpense", expense: { ...expense("expense-forged"), lastChangeId: "forged-change-id" } });
    await applyMutationCommand(SAM, forged);
    expect(stored("expense-forged")?.lastChangeId).toBe(forged.id);
    const next = command({ type: "updateExpense", expense: { ...stored("expense-forged")!, lastChangeId: "forged-change-id" } }, { basedOnChangeId: forged.id });
    await applyMutationCommand(SAM, next);
    expect(stored("expense-forged")?.lastChangeId).toBe(next.id);
  });

  it("stamps groups and payments, and shows members the stamp", async () => {
    const group = envelope().state.groups.find((item) => item.id === "group-coast")!;
    const rename = command({ type: "updateGroup", group: { ...group, name: "Renamed" } }, { basedOnChangeId: "none" });
    await applyMutationCommand(OWNER, rename);
    const pay = command({ type: "addSettlement", settlement: { id: "payment-new", fromId: "person-sam", toId: "me", amount: 100, date: "2027-03-01", groupId: "group-coast", createdAt: 1, createdBy: "me" } });
    await applyMutationCommand(SAM, pay);
    const view = authorizedSnapshot(envelope(), sessionFor(envelope(), SAM));
    expect(view.state.groups.find((item) => item.id === "group-coast")?.lastChangeId).toBe(rename.id);
    expect(view.state.settlements.find((item) => item.id === "payment-new")?.lastChangeId).toBe(pay.id);
    expect(view).not.toHaveProperty("appliedMutationIds");
  });
});

describe("changes that stay strict", () => {
  it("refuses a queued group delete as stale once someone added a cost", async () => {
    const remove = command({ type: "deleteGroup", groupId: "group-coast" });
    await applyMutationCommand(SAM, add("expense-late"));
    await expect(applyMutationCommand(OWNER, remove)).rejects.toMatchObject({ status: 409, code: "stale" });
    expect(envelope().state.groups.some((group) => group.id === "group-coast")).toBe(true);
    expect(stored("expense-late")).toBeDefined();
  });

  it("treats an edit from an old app as it did before", async () => {
    const old = edit("expense-coast-lodge", "Old app");
    await applyMutationCommand(SAM, add("expense-late"));
    await expect(applyMutationCommand(OWNER, old)).rejects.toMatchObject({ status: 409, code: "stale", message: "This item changed on another device. Refresh before trying again." });
    await applyMutationCommand(OWNER, edit("expense-coast-lodge", "Old app, fresh"));
    expect(stored("expense-coast-lodge")?.description).toBe("Old app, fresh");
  });

  it("needs the latest ledger to change a group's status through an edit", async () => {
    const group = envelope().state.groups.find((item) => item.id === "group-coast")!;
    const close = command({ type: "updateGroup", group: { ...group, status: "closed", closedAt: 5 } }, { basedOnChangeId: "none" });
    await applyMutationCommand(SAM, add("expense-late"));
    await expect(applyMutationCommand(OWNER, close)).rejects.toMatchObject({ code: "stale" });
  });

  it("lets a strict change follow the sender's own queued changes, and nothing else", async () => {
    const own = add("expense-own");
    const remove = command({ type: "deleteGroup", groupId: "group-coast" }, { baseRevision: 1, after: [own.id] });
    await applyMutationCommand(OWNER, own);
    await applyMutationCommand(OWNER, remove);
    expect(envelope().state.groups.some((group) => group.id === "group-coast")).toBe(false);
  });

  it("is not fooled when a refused change and a friend's change cancel out in the count", async () => {
    const refused = edit("expense-coast-lodge", "Never applied", "some-other-change");
    const remove = command({ type: "deleteGroup", groupId: "group-coast" }, { baseRevision: 1, after: [refused.id] });
    await applyMutationCommand(SAM, add("expense-late"));
    await expect(applyMutationCommand(OWNER, remove)).rejects.toMatchObject({ code: "stale" });
  });
});

describe("refusal codes and unknown changes", () => {
  it("names closed and forbidden", async () => {
    const closed = envelope().state.expenses.find((item) => item.groupId === "group-city")!;
    await expect(applyMutationCommand(OWNER, command({ type: "deleteExpense", expenseId: closed.id }, { basedOnChangeId: "none" })))
      .rejects.toMatchObject({ status: 409, code: "closed" });
    await expect(applyMutationCommand(SAM, command({ type: "deleteGroup", groupId: "group-coast" })))
      .rejects.toMatchObject({ status: 403, code: "forbidden" });
  });

  it("puts the code beside the message in the response", async () => {
    const { HttpError } = await import("../api/_lib/http.js");
    const response = errorResponse(new HttpError(409, "Busy.", "busy"));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Busy.", code: "busy" });
  });

  it("refuses an unknown change from the owner and from members", () => {
    for (const account of [OWNER, SAM]) {
      expect(() => authorizeMutation(envelope(), sessionFor(envelope(), account), command({ type: "wipe" } as never)))
        .toThrowError(expect.objectContaining({ status: 403 }));
    }
  });

  it("throws on an unknown change instead of returning nothing", () => {
    expect(() => applyFinancialMutation(seedState(), { type: "wipe" } as never, "me")).toThrow(/unknown/i);
  });
});

describe("groups the caller cannot see", () => {
  const refusal = async (mutation: FinancialMutation, extra: Partial<MutationCommand> = {}) => {
    const error = await applyMutationCommand(SAM, command(mutation, extra)).then(() => null, (reason: unknown) => reason);
    const response = errorResponse(error);
    return { status: response.status, body: await response.json() };
  };

  // Sam is not in the hidden group.
  beforeEach(() => {
    envelope().state.groups.push({ ...seedState().groups[0], id: "group-hidden", memberIds: ["me", "person-jules"] });
  });

  it("answers the same whether the group is open or closed", async () => {
    const group = envelope().state.groups.find((item) => item.id === "group-hidden")!;
    const old = { basedOnChangeId: "none", baseRevision: -1 };
    const guessedOpen = await refusal({ type: "updateGroup", group: { ...group, status: "open" } }, old);
    const guessedClosed = await refusal({ type: "updateGroup", group: { ...group, status: "closed", closedAt: 5 } }, old);
    expect(guessedClosed).toEqual(guessedOpen);
    expect(guessedClosed).toMatchObject({ status: 403, body: { code: "forbidden" } });
  });

  it("answers the same whether the group exists or not", async () => {
    const into = (groupId: string) => refusal({ type: "addExpense", expense: { ...expense("expense-new"), groupId } });
    const missing = await into("group-missing");
    expect(missing).toEqual(await into("group-hidden"));
    expect(missing).toMatchObject({ status: 403, body: { code: "forbidden" } });
  });
});
