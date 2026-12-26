import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedState } from "./seed";
import type { Expense, FinancialMutation, MutationCommand, ReceiptAttachment, WorkspaceEnvelopeV3 } from "./types";

const fake = await vi.hoisted(async () => (await import("./testing/blobFake")).createLedgerFake());
vi.mock("@vercel/blob", () => fake.module);
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn(() => ({ users: { getUser: vi.fn() } })) }));
const signedIn = vi.hoisted(() => ({ as: "" }));
vi.mock("../api/_lib/auth.js", () => ({ requireAccountId: async () => signedIn.as, clerkClient: () => ({}) }));

const { applyMutationCommand } = await import("../api/_lib/workspace.js");
const upload = (await import("../api/receipts/upload.js")).default;

const OWNER = "account-owner";
const SAM = "account-sam";
const envelope = () => fake.memory.envelope as WorkspaceEnvelopeV3;
const stored = (id = "expense-a") => envelope().state.expenses.find((item) => item.id === id);
let counter = 0;

const run = (account: string, mutation: FinancialMutation, extra: Partial<MutationCommand> = {}) => {
  counter += 1;
  return applyMutationCommand(account, { id: `command-${counter}-abcdefgh`, baseRevision: envelope().revision, createdAt: 1_804_000_000_000 + counter, mutation, ...extra });
};

const cost: Expense = {
  id: "expense-a", description: "Dinner", amount: 1_000, category: "food", date: "2027-03-01", groupId: "group-coast", splitMethod: "equally",
  splits: [{ personId: "me", owes: 500, paid: 1_000 }, { personId: "person-sam", owes: 500, paid: 0 }],
  createdAt: 1_804_000_000_000, createdBy: "me",
};

/** A photo that has already arrived in storage. */
function photo(id: string, account = OWNER, bytes = 100): ReceiptAttachment {
  const storagePath = `private/receipts/${account}/${id}`;
  fake.memory.files.set(storagePath, { body: "x".repeat(bytes), uploadedAt: new Date() });
  return { id, storagePath, fileName: "r.webp", mimeType: "image/webp", sizeBytes: 1, width: 10, height: 10, createdAt: 1, createdBy: account === OWNER ? "me" : "person-sam" };
}
const attach = (receipt: ReceiptAttachment, replaces?: string): FinancialMutation => ({ type: "attachReceipt", expenseId: cost.id, receipt, replaces });

beforeEach(async () => {
  fake.memory.envelope = {
    version: 3, revision: 0, updatedAt: "2027-01-01T00:00:00.000Z", ownerPersonId: "me",
    accountLinks: [
      { accountId: OWNER, personId: "me", role: "owner", status: "active", linkedAt: 1 },
      { accountId: SAM, personId: "person-sam", role: "member", status: "active", linkedAt: 2 },
    ],
    appliedMutationIds: [], receiptUsageBytes: 0, state: seedState(),
  };
  fake.memory.etag = "etag-1";
  fake.memory.writes = 0;
  fake.memory.files.clear();
  process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_store_synthetic";
  await run(OWNER, { type: "addExpense", expense: cost });
});

describe("a photo that arrives after its cost", () => {
  it("is added with the size storage reports", async () => {
    await run(OWNER, attach(photo("photo-0001")));
    expect(stored()?.receipt).toMatchObject({ id: "photo-0001", sizeBytes: 100, createdBy: "me" });
    expect(envelope().receiptUsageBytes).toBe(100);
  });

  it("does not make someone's open edit clash, and the edit keeps the photo", async () => {
    const opened = stored()!;
    await run(OWNER, attach(photo("photo-0001")));
    await run(SAM, { type: "updateExpense", expense: { ...opened, description: "Long dinner" } }, { basedOnChangeId: opened.lastChangeId });
    expect(stored()).toMatchObject({ description: "Long dinner", receipt: { id: "photo-0001" } });
    expect(envelope().receiptUsageBytes).toBe(100);
    expect(fake.memory.files.has("private/receipts/account-owner/photo-0001")).toBe(true);
  });

  it("is not undone by an edit that still carries the photo it replaced", async () => {
    await run(OWNER, attach(photo("photo-0001")));
    const opened = stored()!;
    await new Promise((resolve) => { setTimeout(resolve, 3); });
    await run(OWNER, attach(photo("photo-0002", OWNER, 70), "photo-0001"));
    await run(SAM, { type: "updateExpense", expense: { ...opened, description: "Long dinner" } }, { basedOnChangeId: opened.lastChangeId });
    expect(stored()).toMatchObject({ description: "Long dinner", receipt: { id: "photo-0002" } });
    expect(envelope().receiptUsageBytes).toBe(70);
    expect(fake.memory.files.has("private/receipts/account-owner/photo-0001")).toBe(false);
  });

  it("only goes away when the edit names it", async () => {
    await run(OWNER, attach(photo("photo-0001")));
    const without = { ...stored()!, receipt: undefined };
    await run(OWNER, { type: "updateExpense", expense: without, removedReceiptId: "photo-other" }, { basedOnChangeId: without.lastChangeId });
    expect(stored()?.receipt?.id).toBe("photo-0001");
    await run(OWNER, { type: "updateExpense", expense: without, removedReceiptId: "photo-0001" }, { basedOnChangeId: stored()!.lastChangeId });
    expect(stored()?.receipt).toBeUndefined();
    expect(envelope().receiptUsageBytes).toBe(0);
  });

  it("asks when someone else's photo is already there", async () => {
    await run(SAM, attach(photo("photo-0001", SAM)));
    await expect(run(OWNER, attach(photo("photo-0002")))).rejects.toMatchObject({ status: 409, code: "clash" });
    expect(stored()?.receipt?.id).toBe("photo-0001");
  });

  it("changes nothing the second time", async () => {
    await run(OWNER, attach(photo("photo-0001")));
    await run(OWNER, attach(photo("photo-0001"))).catch(() => undefined);
    expect(stored()?.receipt?.id).toBe("photo-0001");
    expect(envelope().receiptUsageBytes).toBe(100);
  });

  it("is refused without the file, from outside the group, for a closed group, or with another person's file", async () => {
    const missing = photo("photo-0001");
    fake.memory.files.clear();
    await expect(run(OWNER, attach(missing))).rejects.toMatchObject({ status: 400 });
    await expect(run(SAM, attach(photo("photo-0002", OWNER)))).rejects.toMatchObject({ status: 400 });
    const group = envelope().state.groups.find((item) => item.id === cost.groupId)!;
    const { memberIds } = group;
    group.memberIds = memberIds.filter((id) => id !== "person-sam");
    await expect(run(SAM, attach(photo("photo-0003", SAM)))).rejects.toMatchObject({ status: 403 });
    group.memberIds = memberIds;
    group.status = "closed";
    await expect(run(SAM, attach(photo("photo-0004", SAM)))).rejects.toMatchObject({ code: "closed" });
    expect(stored()?.receipt).toBeUndefined();
  });

  it("cannot be added to a private cost by someone who is not part of it", async () => {
    const { groupId: _group, ...rest } = cost;
    envelope().state.expenses.push({ ...rest, id: "expense-private", groupId: null, splits: [{ personId: "me", owes: 500, paid: 1_000 }, { personId: "person-jules", owes: 500, paid: 0 }] });
    await expect(run(SAM, { type: "attachReceipt", expenseId: "expense-private", receipt: photo("photo-0005", SAM) })).rejects.toMatchObject({ status: 403 });
  });
});

describe("asking to send a photo", () => {
  const ask = async (account: string, id: string, path = `private/receipts/${account}/${id}`) => {
    signedIn.as = account;
    const response = await upload.fetch(new Request("https://app.example/api/receipts/upload", {
      method: "POST",
      body: JSON.stringify({ type: "blob.generate-client-token", payload: { pathname: path, multipart: false, clientPayload: JSON.stringify({ groupId: "group-coast", receiptId: id }) } }),
    }));
    return { status: response.status, body: await response.json() as { clientToken?: string; stored?: boolean; error?: string } };
  };

  it("gives permission once, then says the photo is already there", async () => {
    expect((await ask(SAM, "photo-0001")).body.clientToken).toMatch(/^vercel_blob_client_/);
    photo("photo-0001", SAM);
    expect(await ask(SAM, "photo-0001")).toEqual({ status: 200, body: { stored: true } });
  });

  it("says nothing about other people's files", async () => {
    photo("photo-0001", OWNER);
    const { status, body } = await ask(SAM, "photo-0001", "private/receipts/account-owner/photo-0001");
    expect(status).toBe(400);
    expect(body.stored).toBeUndefined();
  });
});
