import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  doc: "",
  deleted: [] as string[][],
  blobs: [] as Array<{ pathname: string; uploadedAt: Date }>,
}));

vi.mock("@vercel/blob", () => ({
  BlobPreconditionFailedError: class extends Error {},
  get: async () => ({ statusCode: 200, stream: new Response(store.doc).body, blob: { etag: '"1"' } }),
  put: async (path: string, body: string) => { if (path === LEDGER) store.doc = body; },
  head: async () => ({ size: 10, contentType: "image/jpeg" }),
  del: async (paths: string[]) => { store.deleted.push(paths); },
  list: async () => ({ blobs: store.blobs, hasMore: false }),
}));

import { isReceiptPath } from "./receiptPaths.js";
import { assertUploadAllowance, MAX_UNATTACHED_RECEIPTS } from "./uploads.js";
import { applyMutationCommand } from "./workspace.js";

const LEDGER = "private/workspace-v3.json";
const person = (id: string) => ({ id, name: id, color: "#000000" });
const split = (personId: string, owes: number, paid: number) => ({ personId, owes, paid });
const expense = {
  id: "expense-1", description: "Dinner", amount: 100, category: "food", date: "2027-01-01", groupId: "group-1",
  splitMethod: "equally", splits: [split("owner", 50, 100), split("member", 50, 0)], createdAt: 1, createdBy: "member",
};
const receipt = {
  id: "receipt-01", storagePath: "private/receipts/acct-member/receipt-01", fileName: "r.webp", mimeType: "image/webp",
  sizeBytes: 10, width: 10, height: 10, createdAt: 1, createdBy: "member",
};

let commands = 0;
const revision = () => (JSON.parse(store.doc) as { revision: number }).revision;
const run = (mutation: unknown) =>
  applyMutationCommand("acct-member", { id: `command-${commands += 1}`, baseRevision: revision(), createdAt: 1, mutation } as never);

beforeEach(() => {
  process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN = "test-token";
  store.deleted = [];
  store.blobs = [];
  store.doc = JSON.stringify({
    version: 3, revision: 1, updatedAt: "", ownerPersonId: "owner", appliedMutationIds: [], receiptUsageBytes: 0,
    accountLinks: [{ accountId: "acct-member", personId: "member", role: "member", status: "active", linkedAt: 1 }],
    state: {
      people: ["owner", "member", "friend", "stranger"].map(person),
      groups: [{ id: "group-1", name: "Trip", memberIds: ["owner", "member", "friend"], type: "other", createdAt: 1, simplifyDebts: false }],
      expenses: [], settlements: [], reconciliation: {}, defaultCurrency: "CAD",
    },
  });
});

describe("receipt paths", () => {
  it("refuses a new receipt that points at another file", async () => {
    await expect(run({ type: "addExpense", expense: { ...expense, receipt: { ...receipt, storagePath: LEDGER } } })).rejects.toThrow(/metadata is invalid/);
    await expect(run({ type: "addExpense", expense: { ...expense, receipt: { storagePath: LEDGER, sizeBytes: 0 } } })).rejects.toThrow(/receipt id/);
    expect(store.deleted).toEqual([]);
  });

  it("refuses to repoint an attached receipt", async () => {
    await run({ type: "addExpense", expense: { ...expense, receipt } });
    await expect(run({ type: "updateExpense", expense: { ...expense, receipt: { ...receipt, storagePath: LEDGER } } })).rejects.toThrow(/metadata is invalid/);
  });

  it("keeps the recorded file details when the attachment is unchanged", async () => {
    await run({ type: "addExpense", expense: { ...expense, receipt } });
    const after = await run({ type: "updateExpense", expense: { ...expense, receipt: { ...receipt, sizeBytes: -5 } } });
    expect(after.state.expenses[0].receipt?.sizeBytes).toBe(10);
  });

  it("leaves the image alone when an existing expense is added again", async () => {
    await run({ type: "addExpense", expense: { ...expense, receipt } });
    await expect(run({ type: "addExpense", expense })).rejects.toMatchObject({ status: 409, code: "invalid" });
    expect(store.deleted).toEqual([]);
  });

  it("only treats receipt images as removable or viewable", () => {
    expect(isReceiptPath(receipt.storagePath)).toBe(true);
    expect(isReceiptPath(LEDGER)).toBe(false);
  });
});

describe("input validation", () => {
  it("refuses an unknown change and keeps the ledger", async () => {
    const before = store.doc;
    await expect(run({ type: "anything" })).rejects.toThrow(/unknown change/);
    expect(store.doc).toBe(before);
  });

  it("refuses values that would break the display", async () => {
    await expect(run({ type: "addExpense", expense: { ...expense, description: { a: 1 } } })).rejects.toThrow(/description/);
    await expect(run({ type: "addExpense", expense: { ...expense, date: "soon" } })).rejects.toThrow(/date/);
  });
});

describe("member expenses outside a group", () => {
  const direct = { ...expense, groupId: null };

  it("needs the member to pay or owe something", async () => {
    const splits = [split("owner", 0, 100), split("friend", 100, 0), split("member", 0, 0)];
    await expect(run({ type: "addExpense", expense: { ...direct, splits } })).rejects.toThrow(/cannot change/);
  });

  it("cannot involve someone the member cannot see", async () => {
    const splits = [split("member", 50, 100), split("stranger", 50, 0)];
    await expect(run({ type: "addExpense", expense: { ...direct, splits } })).rejects.toThrow(/cannot add this person/);
    await expect(run({ type: "addSettlement", settlement: { id: "s1", fromId: "member", toId: "stranger", amount: 5, date: "2027-01-01", groupId: null, createdAt: 1 } })).rejects.toThrow(/cannot record/);
  });

  it("still allows an ordinary one", async () => {
    const after = await run({ type: "addExpense", expense: direct });
    expect(after.state.expenses).toHaveLength(1);
  });
});

describe("unattached uploads", () => {
  const upload = (index: number, ageDays: number) => ({
    pathname: `private/receipts/acct-member/upload-${index}`,
    uploadedAt: new Date(Date.now() - ageDays * 86_400_000),
  });
  const allow = () => assertUploadAllowance(JSON.parse(store.doc), "acct-member", "test-token");

  it("caps recent uploads", async () => {
    store.blobs = Array.from({ length: MAX_UNATTACHED_RECEIPTS }, (_, index) => upload(index, 1));
    await expect(allow()).rejects.toThrow(/Too many/);
  });

  it("removes abandoned uploads", async () => {
    store.blobs = [upload(1, 31), upload(2, 1)];
    await allow();
    expect(store.deleted).toEqual([["private/receipts/acct-member/upload-1"]]);
  });
});
