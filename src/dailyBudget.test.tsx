import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { validateMutation } from "../api/_lib/validation";
import { DailyBudgetCard } from "./components/DailyBudgetCard";
import { budgetTotal, isBrazil, RIO_DAY, spentOn, tripDayCount } from "./dailyBudget";
import { applyFinancialMutation } from "./domain";
import { seedState } from "./seed";
import { installBrowser } from "./testing/browser";
import type { AppState, DailyBudget, Expense, Group } from "./types";
import { today, yesterday } from "./utils/dates";
import { maskAmounts } from "./utils/money";

const store = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("./store", () => ({ useStore: () => store.current, uid: () => "new-1" }));

const PLAN: DailyBudget = { currency: "CAD", amounts: [{ category: "food", amountMinor: 40_00 }, { category: "transit", amountMinor: 5_01 }] };
let state: AppState;
let trip: Group;
const cost = (over: Partial<Expense>): Expense => ({ ...state.expenses[0], id: "c", description: "Thing", category: "food", date: today(), splits: [{ personId: "me", owes: 10_00, paid: 0 }], ...over });
const asOwner = (manageAllGroups: boolean) => { store.current = { state, currentPersonId: "me", session: { capabilities: { manageAllGroups } }, dispatch: vi.fn() }; };
const words = (expenses: Expense[] = []) => renderToStaticMarkup(<DailyBudgetCard group={trip} expenses={expenses} />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

beforeEach(() => {
  installBrowser();
  maskAmounts(false);
  state = seedState();
  trip = { ...state.groups.find((group) => group.id === "group-coast")!, homeCurrency: "CAD", status: "open", startDate: yesterday(), endDate: "2999-01-01", dailyBudget: PLAN };
  asOwner(true);
});

describe("adding it up", () => {
  it("counts both ends of the trip, and nothing for missing or reversed dates", () => {
    expect(tripDayCount({ startDate: "2030-06-05", endDate: "2030-06-15" })).toBe(11);
    expect(tripDayCount({ startDate: "2030-06-05", endDate: "2030-06-05" })).toBe(1);
    expect(tripDayCount({ startDate: "2030-06-05" })).toBe(0);
    expect(tripDayCount({ startDate: "2030-06-15", endDate: "2030-06-05" })).toBe(0);
  });

  it("counts only this person's share of that day, without flights and stays", () => {
    const costs = [cost({}), cost({ date: yesterday() }), cost({ category: "flights" }), cost({ category: "lodging" }), cost({ splits: [{ personId: "person-sam", owes: 9_00, paid: 0 }] })];
    expect(spentOn(today(), costs, "me")).toBe(10_00);
  });

  it("adds in whole cents", () => {
    expect(budgetTotal(PLAN)).toBe(45_01);
    expect(budgetTotal(undefined)).toBe(0);
    expect(Object.values(RIO_DAY).every(Number.isSafeInteger)).toBe(true);
  });

  it("offers Rio prices only for Brazil", () => {
    expect(["Brazil 2030", "Rio", "Brasil"].every(isBrazil)).toBe(true);
    expect(["Rios family", "Ontario", "Lisbon"].some(isBrazil)).toBe(false);
  });
});

describe("the card", () => {
  it("shows the plan and what is left today", () => {
    const text = words([cost({})]);
    expect(text).toContain("$45.01");
    expect(text).toContain("$35.01 left of the plan");
  });

  it("says when today went over", () => expect(words([cost({ splits: [{ personId: "me", owes: 50_01, paid: 0 }] })])).toContain("$5.00 over the plan"));

  it("compares nothing before the trip", () => {
    trip = { ...trip, startDate: "2998-12-31" };
    expect(words([cost({})])).not.toContain("Your share today");
    expect(words()).toContain("2 days: $90.02 each");
  });

  it("keeps to its own currency until a rate is known", () => {
    trip = { ...trip, dailyBudget: { ...PLAN, currency: "BRL" } };
    const text = words([cost({})]);
    expect(text).toContain("R$45.01");
    expect(text).not.toContain("Your share today");
  });

  it("is only offered to the person who can set it, and goes when the trip ends", () => {
    trip = { ...trip, dailyBudget: undefined };
    expect(words()).toContain("Set a daily budget");
    asOwner(false);
    expect(words()).toBe("");
    trip = { ...trip, dailyBudget: PLAN };
    expect(words()).not.toContain("Change");
    trip = { ...trip, startDate: "2020-01-01", endDate: "2020-01-02" };
    expect(words()).toBe("");
  });

  it("hides its amounts with the rest", () => {
    maskAmounts(true);
    expect(words([cost({})])).not.toMatch(/\$\d/);
  });
});

describe("saving it", () => {
  const group = () => state.groups.find((item) => item.id === "group-coast")!;
  const edit = (change: Partial<Group>) => { state = applyFinancialMutation(state, { type: "updateGroup", group: { ...group(), ...change } }, "me"); };

  it("survives an edit from a phone that has never heard of it, and can be cleared", () => {
    edit({ dailyBudget: PLAN });
    edit({ name: "Renamed", dailyBudget: undefined });
    expect(group()).toMatchObject({ name: "Renamed", dailyBudget: PLAN });
    edit({ dailyBudget: { currency: "CAD", amounts: [] } });
    expect(budgetTotal(group().dailyBudget)).toBe(0);
  });

  it("refuses anything that is not a plain list of whole amounts", () => {
    const save = (dailyBudget: unknown) => () => validateMutation({ type: "updateGroup", group: { ...group(), dailyBudget } as Group });
    expect(save(PLAN)).not.toThrow();
    expect(save(undefined)).not.toThrow();
    for (const amountMinor of [1.5, -1, "5", 100_000_001]) expect(save({ currency: "CAD", amounts: [{ category: "food", amountMinor }] })).toThrow();
    for (const bad of [5, {}, { currency: "reais", amounts: [] }, { currency: "CAD", amounts: {} }]) expect(save(bad)).toThrow();
  });
});
