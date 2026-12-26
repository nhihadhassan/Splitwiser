import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyFinancialMutation, isBalancedExpense } from "./domain";
import { createCommand, replayOfflineOutbox } from "./offline";
import { sharesFromPicks } from "./picks";
import { seedState } from "./seed";
import type { AppState, Expense, FinancialMutation, MutationCommand, ReceiptPick, WorkspaceEnvelopeV3 } from "./types";
import { splitsFromOriginals } from "./utils/currency";

const fake = await vi.hoisted(async () => (await import("./testing/blobFake")).createLedgerFake());
vi.mock("@vercel/blob", () => fake.module);
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn(() => ({ users: { getUser: vi.fn() } })) }));
const { applyMutationCommand } = await import("../api/_lib/workspace.js");

const [OWNER, SAM, JULES, LEE] = ["account-owner", "account-sam", "account-jules", "account-lee"];
const PEOPLE = ["me", "person-sam", "person-jules"];
const pick = (id: string, minor: number, by: string[] = []): ReceiptPick => ({ id, label: id, minor, by });
const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);
const dinner = (extra: Partial<Expense> = {}): Expense => ({
  id: "dinner", description: "Dinner", amount: 11_000, category: "food", date: "2030-06-01", groupId: "group-coast", splitMethod: "exact",
  splits: PEOPLE.map((personId, index) => ({ personId, owes: index ? 3_667 : 3_666, paid: index ? 0 : 11_000 })),
  picks: [pick("steak", 6_000), pick("salad", 2_000), pick("wine", 2_000)], createdAt: 1, createdBy: "me", ...extra,
});

describe("shares from picks", () => {
  it("follows what people had, with tax and service in proportion", () => {
    const shares = sharesFromPicks(11_000, PEOPLE, [pick("steak", 6_000, ["me"]), pick("salad", 2_000, ["person-sam"]), pick("wine", 2_000, ["me", "person-sam"])]);
    expect([...shares.values()]).toEqual([7_700, 3_300, 0]);
  });

  it("always adds up to the total, whatever is picked", () => {
    let seed = 7;
    const random = (below: number) => { seed = (seed * 48_271) % 2_147_483_647; return seed % below; };
    for (let round = 0; round < 2_000; round += 1) {
      const people = Array.from({ length: 2 + random(11) }, (_, index) => `p${index}`);
      const picks = Array.from({ length: 1 + random(30) }, (_, index) => pick(`i${index}`, 1 + random(90_000), people.filter(() => random(3) === 0)));
      const total = 1 + random(3_000_000);
      const shares = sharesFromPicks(total, people, picks);
      expect(sum(shares.values())).toBe(total);
      expect([...shares.values()].every((share) => Number.isInteger(share) && share >= 0)).toBe(true);
    }
  });

  it("copes with the longest and dearest bill allowed", () => {
    expect(sum(sharesFromPicks(2_000_000_001, PEOPLE, Array.from({ length: 100 }, (_, index) => pick(`i${index}`, 100_000_000, index % 2 ? ["me"] : []))).values())).toBe(2_000_000_001);
  });
});

describe("picking through the server", () => {
  const envelope = () => fake.memory.envelope as WorkspaceEnvelopeV3;
  const stored = () => envelope().state.expenses.find((expense) => expense.id === "dinner")!;
  let counter = 0;
  const send = (account: string, mutation: FinancialMutation, extra: Partial<MutationCommand> = {}) => applyMutationCommand(account, { id: `command-${++counter}-abcdefgh`, baseRevision: 0, createdAt: counter, mutation, ...extra });
  const choose = (account: string, ...ids: string[]) => send(account, { type: "pickItems", expenseId: "dinner", picks: ids.map((id) => ({ id, on: true })) });
  const owes = () => stored().splits.map((split) => split.owes);

  beforeEach(async () => {
    const state = seedState();
    state.people.push({ id: "person-lee", name: "Lee", color: "#111111" });
    fake.memory.envelope = {
      version: 3, revision: 0, updatedAt: "2030-01-01T00:00:00.000Z", ownerPersonId: "me",
      accountLinks: [
        { accountId: OWNER, personId: "me", role: "owner", status: "active", linkedAt: 1 },
        { accountId: SAM, personId: "person-sam", role: "member", status: "active", linkedAt: 2 },
        { accountId: JULES, personId: "person-jules", role: "member", status: "active", linkedAt: 3 },
        { accountId: LEE, personId: "person-lee", role: "member", status: "active", linkedAt: 4 },
      ],
      appliedMutationIds: [], receiptUsageBytes: 0, state,
    };
    fake.memory.etag = "etag-1";
    process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN = "synthetic-test-token";
    await send(OWNER, { type: "addExpense", expense: dinner() });
  });

  it("lets everyone pick at once, each only for themselves", async () => {
    await Promise.all([choose(OWNER, "steak"), choose(SAM, "salad", "wine"), choose(JULES, "wine", "gone")]);
    expect(stored().picks!.map((item) => [...item.by].sort())).toEqual([["me"], ["person-sam"], ["person-jules", "person-sam"]]);
    expect(owes()).toEqual([6_600, 3_300, 1_100]);
    expect(isBalancedExpense(stored())).toBe(true);
    await expect(choose(LEE, "steak")).rejects.toMatchObject({ status: 403 });
  });

  it("keeps picks that arrive while someone edits the cost", async () => {
    const opened = stored();
    await choose(SAM, "salad");
    await send(OWNER, { type: "updateExpense", expense: { ...opened, description: "Big dinner", amount: 22_000, originalAmountMinor: 22_000, splits: opened.splits.map((split, index) => ({ ...split, owes: index ? 7_333 : 7_334, paid: split.paid * 2 })) } }, { basedOnChangeId: opened.lastChangeId });
    expect(stored().picks![1].by).toEqual(["person-sam"]);
    expect(sum(owes())).toBe(22_000);
    expect(stored().description).toBe("Big dinner");
  });

  it("stops picking once the cost is split another way", async () => {
    const { picks: _gone, ...rest } = stored();
    await send(OWNER, { type: "updateExpense", expense: rest }, { basedOnChangeId: rest.lastChangeId });
    expect(stored().picks).toBeUndefined();
    await expect(choose(SAM, "steak")).rejects.toThrow("split another way");
  });

  it("refuses items that are not real amounts", async () => {
    for (const minor of [0, -5, 1.5, 100_000_001]) await expect(send(OWNER, { type: "addExpense", expense: dinner({ id: "bad", picks: [pick("x", minor)] }) })).rejects.toMatchObject({ status: 400 });
  });
});

describe("picking abroad and offline", () => {
  it("shares reais first, and the home cents follow", () => {
    const state: AppState = seedState();
    const splits = splitsFromOriginals(2_500, PEOPLE.map((personId, index) => ({ personId, owesOriginal: index ? 3_333 : 3_334, paidOriginal: index ? 0 : 10_000 })));
    const added = applyFinancialMutation(state, { type: "addExpense", expense: dinner({ amount: 2_500, homeCurrency: "CAD", originalCurrency: "BRL", originalAmountMinor: 10_000, fx: { rate: "0.25", rateDate: "2030-06-01", source: "manual" }, splits }) }, "me", 1, "c1");
    const command = createCommand(added, [], 1, { type: "pickItems", expenseId: "dinner", picks: [{ id: "steak", on: true }] }, "c2");
    const after = replayOfflineOutbox(added, [command], "person-sam").expenses.find((expense) => expense.id === "dinner")!;
    expect(sum(after.splits.map((split) => split.owes))).toBe(2_500);
    expect(after.splits.map((split) => split.owesOriginal)).toEqual([1_334, 7_333, 1_333]);
    expect(after.lastChangeId).toBe("c1");
  });
});
