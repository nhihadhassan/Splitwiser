import { describe, expect, it } from "vitest";
import { validateMutation } from "../api/_lib/validation";
import { cashPots, paysNext } from "./cashPot";
import { applyFinancialMutation } from "./domain";
import { isFiscalLink } from "./fiscalReceipt";
import { seedState } from "./seed";
import { copiedItems, placesAsText } from "./tripTemplate";
import type { Expense, FinancialMutation, TripItem } from "./types";
import { buildLedger, netBalances } from "./utils/balances";

const cash = (id: string, createdBy: string, priceMinor?: number): TripItem => ({ id, groupId: "group-coast", kind: "cash", title: "Cash for everyone", priceMinor, currency: "BRL", votes: [], doneBy: [], createdBy, createdAt: 1 });
const spend = (id: string, payer: string, minor: number, extra: Partial<Expense> = {}): Expense => {
  const people = ["me", "person-sam"]; const cad = minor / 4;
  return { id, description: id, amount: cad, category: "food", date: "2030-06-01", groupId: "group-coast", splitMethod: "equally", paidWith: "pot", homeCurrency: "CAD", originalCurrency: "BRL", originalAmountMinor: minor, fx: { rate: "0.25", rateDate: "2030-06-01", source: "manual" }, createdAt: 1, createdBy: payer,
    splits: people.map((personId) => ({ personId, owes: cad / 2, owesOriginal: minor / 2, paid: personId === payer ? cad : 0, paidOriginal: personId === payer ? minor : 0 })), ...extra };
};

describe("cash pot", () => {
  it("counts what is left, and taking out cash changes nobody's balance", () => {
    let state = seedState();
    const before = netBalances(buildLedger(state, { groupId: "group-coast" }));
    state = applyFinancialMutation(state, { type: "addTripItems", items: [cash("c1", "me", 50_000)] }, "me", 1, "x1");
    expect(netBalances(buildLedger(state, { groupId: "group-coast" }))).toEqual(before);
    state = applyFinancialMutation(state, { type: "addTripItems", items: [cash("c2", "me", 20_000)] }, "person-sam", 1, "x2");
    state = applyFinancialMutation(state, { type: "addExpense", expense: spend("chairs", "me", 12_000) }, "person-sam", 1, "x3");
    state = applyFinancialMutation(state, { type: "addExpense", expense: spend("by card", "me", 8_000, { paidWith: "card" }) }, "me", 1, "x4");
    expect(cashPots(state, "group-coast")).toEqual([{ currency: "BRL", put: 70_000, spent: 12_000, left: 58_000, holders: [{ personId: "me", left: 38_000 }, { personId: "person-sam", left: 20_000 }] }]);
  });

  it("only lets people add or remove their own cash", () => {
    const state = applyFinancialMutation(seedState(), { type: "addTripItems", items: [cash("c1", "person-sam", 50_000)] }, "me", 1, "x1");
    expect(state.tripItems![0].createdBy).toBe("me");
    expect(() => applyFinancialMutation(state, { type: "deleteTripItem", itemId: "c1" }, "person-sam", 2, "x2")).toThrow("Only the person");
    expect(() => applyFinancialMutation(state, { type: "updateTripItem", item: { ...state.tripItems![0], priceMinor: 1 } }, "me", 2, "x2")).toThrow("add it again");
    expect(() => applyFinancialMutation(state, { type: "addTripItems", items: [cash("c3", "me")] }, "me", 2, "x2")).toThrow("how much");
  });
});

it("asks whoever is furthest behind to pay next", () => {
  expect(paysNext(new Map([["a", 500], ["b", -100], ["c", -400]]), ["a", "b", "c"])).toBe("c");
  expect(paysNext(new Map([["a", 0]]), ["a", "b"])).toBeNull();
});

describe("official receipts", () => {
  // Made up, with a right check digit.
  const body = "3530061122233300018165001000012345110001234";
  const digit = (() => { let sum = 0; for (let i = 42, w = 2; i >= 0; i -= 1, w = w === 9 ? 2 : w + 1) sum += Number(body[i]) * w; const d = 11 - (sum % 11); return d > 9 ? 0 : d; })();
  const link = (host = "www.fazenda.sp.gov.br", key = `${body}${digit}`) => `https://${host}/nfce/qrcode?p=${key}|2|1|1|ABCDEF`;

  it("opens only a government page about a real receipt", () => {
    expect(isFiscalLink(link())).toBe(true);
    for (const bad of [link("evil.example"), link("gov.br.evil.example"), link("evilgov.br"), link(undefined, `${body}${(digit + 1) % 10}`), "https://www.fazenda.sp.gov.br/", "javascript:alert(1)", null, 5]) expect(isFiscalLink(bad)).toBe(false);
  });

  it("is checked by the server too", () => {
    const change = (fiscalUrl: string): FinancialMutation => ({ type: "addExpense", expense: spend("x", "me", 400, { fiscalUrl }) });
    expect(() => validateMutation(change(link()))).not.toThrow();
    expect(() => validateMutation(change(link("evil.example")))).toThrow();
    expect(() => validateMutation({ type: "addExpense", expense: spend("x", "me", 400, { paidWith: "gold" as never }) })).toThrow();
  });
});

it("copies a trip without money, dates, stays or people", () => {
  const items: TripItem[] = [
    { ...cash("c", "me", 5_000) }, { ...cash("s", "me", 90_000), kind: "stay", title: "Secret loft", address: "Private street 1", date: "2030-06-01" },
    { ...cash("p", "me", 7_000), kind: "place", title: "Lookout", url: "https://example.com/a", notes: "Sam is afraid of heights", date: "2030-06-02", votes: ["me"], doneBy: ["me"] }, { ...cash("t", "me"), kind: "task", title: "Insurance" },
  ];
  let next = 0;
  const copy = copiedItems(items, "new", () => `n${next += 1}`);
  expect(copy.map((item) => item.title)).toEqual(["Lookout", "Insurance"]);
  expect(JSON.stringify(copy)).not.toMatch(/7000|afraid|2030|"me"|loft/i);
  expect(placesAsText("Coast", items)).toBe("Coast\n• Lookout\n  https://example.com/a");
});
