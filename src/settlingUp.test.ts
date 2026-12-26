import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedState } from "./seed";
import type { FinancialMutation, Settlement, WorkspaceEnvelopeV3 } from "./types";
import { payPalLink, payPalName } from "./utils/payPal";

const fake = await vi.hoisted(async () => (await import("./testing/blobFake")).createLedgerFake());
vi.mock("@vercel/blob", () => fake.module);
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn(() => ({ users: { getUser: vi.fn() } })) }));
const { applyMutationCommand } = await import("../api/_lib/workspace.js");

const [OWNER, SAM, JULES] = ["account-owner", "account-sam", "account-jules"];
const envelope = () => fake.memory.envelope as WorkspaceEnvelopeV3;
let counter = 0;
const send = (account: string, mutation: FinancialMutation) => applyMutationCommand(account, { id: `command-${++counter}-abcdefgh`, baseRevision: 0, createdAt: counter, mutation });
const pay = (id: string, extra: Partial<Settlement> = {}): FinancialMutation => ({ type: "addSettlement", settlement: { id, fromId: "person-sam", toId: "me", amount: 500, date: "2030-06-01", groupId: "group-coast", createdAt: 1, createdBy: "x", ...extra } });
const received = (id: string) => envelope().state.settlements.find((item) => item.id === id)?.received;

beforeEach(() => {
  const state = seedState();
  state.people.push({ id: "person-lee", name: "Lee", color: "#111111" });
  state.groups.find((group) => group.id === "group-coast")!.memberIds.push("person-lee");
  fake.memory.envelope = {
    version: 3, revision: 0, updatedAt: "2030-01-01T00:00:00.000Z", ownerPersonId: "me",
    accountLinks: [
      { accountId: OWNER, personId: "me", role: "owner", status: "active", linkedAt: 1 },
      { accountId: SAM, personId: "person-sam", role: "member", status: "active", linkedAt: 2 },
      { accountId: JULES, personId: "person-jules", role: "member", status: "active", linkedAt: 3 },
    ],
    appliedMutationIds: [], receiptUsageBytes: 0, state,
  };
  fake.memory.etag = "etag-1";
  process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN = "synthetic-test-token";
});

describe("saying a payment arrived", () => {
  it("waits for the receiver, whatever the payer claims", async () => {
    await send(SAM, pay("p1", { received: true }));
    expect(received("p1")).toBe(false);
    await expect(send(SAM, { type: "confirmSettlement", settlementId: "p1" })).rejects.toThrow("Only the person who was paid");
    await expect(send(JULES, { type: "confirmSettlement", settlementId: "p1" })).rejects.toThrow("Only the person who was paid");
    await send(OWNER, { type: "confirmSettlement", settlementId: "p1" });
    expect(received("p1")).toBe(true);
    await send(OWNER, { type: "confirmSettlement", settlementId: "p1" });
    expect(received("p1")).toBe(true);
  });

  it("needs no second step when the receiver recorded it, or has no account", async () => {
    await send(OWNER, pay("p2"));
    expect(received("p2")).toBe(true);
    await send(SAM, pay("p3", { toId: "person-lee" }));
    expect(received("p3")).toBeUndefined();
  });

  it("does not let the owner confirm for someone else, or a stranger touch a private payment", async () => {
    await send(OWNER, pay("p4", { fromId: "me", toId: "person-sam", groupId: null }));
    await expect(send(OWNER, { type: "confirmSettlement", settlementId: "p4" })).rejects.toThrow();
    await expect(send(JULES, { type: "confirmSettlement", settlementId: "p4" })).rejects.toMatchObject({ status: 403 });
    await expect(send(SAM, { type: "confirmSettlement", settlementId: "none" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("PayPal names", () => {
  const nameOf = (id: string) => envelope().state.people.find((person) => person.id === id)?.payPal;

  it("belong to the person who sets them", async () => {
    await send(SAM, { type: "setPayPal", name: "samtest" });
    expect(nameOf("person-sam")).toBe("samtest");
    expect(nameOf("me")).toBeUndefined();
    await send(OWNER, { type: "addPerson", person: { id: "new", name: "New", color: "#111111", payPal: "elsewhere" } });
    expect(nameOf("new")).toBeUndefined();
    await send(SAM, { type: "setPayPal" });
    expect(nameOf("person-sam")).toBeUndefined();
  });

  it("refuses anything that could change where the link goes", async () => {
    for (const name of ["a/b", "x?y", "../z", "", "a".repeat(21)]) await expect(send(SAM, { type: "setPayPal", name })).rejects.toMatchObject({ status: 400 });
    expect(payPalLink("a/../b", 500, "CAD")).toBeNull();
    expect(payPalLink("samtest", 24333, "CAD")).toBe("https://www.paypal.com/paypalme/samtest/243.33CAD");
    expect(["samtest", "@samtest", "paypal.me/samtest", "https://www.paypal.com/paypalme/samtest/5?x"].map(payPalName)).toEqual(Array(4).fill("samtest"));
    for (const text of ["https://evil.example/samtest", "sam/test", "sam test", "paypal.me/"]) expect(payPalName(text)).toBeNull();
  });
});
