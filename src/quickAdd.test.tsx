import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddExpenseModal, type AddExpenseModalProps } from "./components/AddExpenseModal";
import { applyFinancialMutation } from "./domain";
import { keepUnfinishedLine, forgetUnfinishedLines, likelyGroupId, unfinishedLine } from "./quickAdd";
import { seedState } from "./seed";
import { installBrowser, type TestElement } from "./testing/browser";
import type { AppState, Expense } from "./types";
import { today, yesterday } from "./utils/dates";

const store = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("./store", () => ({ useStore: () => store.current, uid: () => "expense-new-1" }));

let browser: ReturnType<typeof installBrowser>;
let root: Root;
let state: AppState;
let saved: Expense[];
let closed: number;

beforeEach(() => {
  browser = installBrowser();
  root = createRoot(browser.root);
  state = seedState();
  state.expenses = [];
  saved = [];
  closed = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const query = new URL(url, "https://app.example").searchParams;
    return Response.json({ base: query.get("base"), quote: query.get("quote"), date: "2026-12-22", rate: "0.25", fetchedAt: "2026-12-23T10:00:00.000Z" });
  }));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const nodes = (node: TestElement = (document.body as unknown as TestElement)): TestElement[] => [node, ...node.childNodes.flatMap(nodes)];
const props = (node: TestElement) => node[Object.keys(node).find((key) => key.startsWith("__reactProps$"))!] as Record<string, any>;
const ending = (suffix: string) => nodes().find((node) => node.getAttribute("id")?.endsWith(suffix))!;
const named = (name: string) => nodes().find((node) => node.getAttribute("aria-label")?.startsWith(name))!;
const click = async (label: string) => { await act(async () => browser.click(label)); await settle(); };
const tap = async (name: string) => { await act(async () => props(named(name)).onClick()); };
const type = async (value: string) => { await act(async () => props(ending("-line")).onChange({ target: { value } })); await settle(); };
const choose = async (node: TestElement, value: string) => { await act(async () => props(node).onChange({ target: { value } })); await settle(); };
const enter = async () => {
  await act(async () => props(ending("-line")).onKeyDown({ key: "Enter", nativeEvent: { isComposing: false }, preventDefault() {} }));
  await settle();
};
const line = () => props(ending("-line")).value as string;
const faces = () => ["You", "Sam", "Jules"].filter((name) => named(name)?.getAttribute("aria-pressed") === "true");
const owed = (expense: Expense) => Object.fromEntries(expense.splits.map((split) => [split.personId, split.owes]));

async function open(given: Partial<AddExpenseModalProps> = { groupId: "group-coast" }) {
  store.current = {
    state, currentPersonId: "me", session: { accountId: "local" }, peopleById: new Map(state.people.map((person) => [person.id, person])),
    photos: { waiting: [], problems: {} },
    saveExpense: async (action: { expense: Expense }) => {
      // The server's own rules must accept whatever the form builds.
      applyFinancialMutation(state, { type: "addExpense", expense: action.expense }, "me");
      saved.push(action.expense);
    },
  };
  await act(async () => root.render(<MemoryRouter key={Math.random()}><AddExpenseModal onClose={() => { closed += 1; }} {...given} /></MemoryRouter>));
  await settle();
}

const past = (over: Partial<Expense>): Expense => ({
  id: "expense-past", description: "Before", amount: 10_000, category: "food", date: "2026-12-20", groupId: "group-coast", splitMethod: "equally",
  createdAt: 5, createdBy: "me", homeCurrency: "CAD",
  splits: [{ personId: "me", owes: 5_000, paid: 10_000 }, { personId: "person-sam", owes: 5_000, paid: 0 }], ...over,
});

describe("adding a cost from one line", () => {
  it("shows what it understood, then saves on Enter", async () => {
    await open();
    await type("Dinner 240, not Sam");
    expect(browser.text()).toContain("$240.00");
    expect(browser.text()).toContain("Food · Today");
    expect(faces()).toEqual(["You", "Jules"]);
    expect(named("Jules").textContent).toContain("$120.00");
    await enter();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ description: "Dinner", amount: 24_000, category: "food", date: today(), groupId: "group-coast", splitMethod: "equally" });
    expect(owed(saved[0])).toEqual({ me: 12_000, "person-jules": 12_000 });
    expect(closed).toBe(1);
  });

  it("saves reais with the rate, starting from the last cost's currency", async () => {
    state.expenses = [past({ originalCurrency: "BRL", originalAmountMinor: 40_000, fx: { rate: "0.25", rateDate: "2026-12-20", source: "frankfurter" } })];
    await open();
    await type("Churrasco 90,00 ontem");
    expect(browser.text()).toContain("R$90.00");
    expect(browser.text()).toContain("$22.50 · R$1 = $0.25");
    expect(browser.text()).toContain("Food · Yesterday");
    await click("Save");
    expect(saved[0]).toMatchObject({ amount: 2_250, originalCurrency: "BRL", originalAmountMinor: 9_000, date: yesterday() });
  });

  it("switches currency when the line names one, and back when it no longer does", async () => {
    await open();
    await type("Taxi R$30");
    expect(browser.text()).toContain("R$30.00");
    await type("Taxi 30");
    expect(browser.text()).not.toContain("R$30.00");
    await choose(named("Currency"), "EUR");
    await type("Taxi 30 to the hotel");
    expect(browser.text()).toContain("EUR 30.00");
  });

  it("reads a bare dollar sign as the chosen group's dollars", async () => {
    state.groups.find((group) => group.id === "group-cabin")!.homeCurrency = "USD";
    await open();
    await type("Taxi $30");
    expect(props(named("Currency")).value).toBe("CAD");
    await choose(ending("-quick-group"), "group-cabin");
    expect(props(named("Currency")).value).toBe("USD");
  });

  it("asks for a rate only when there is none", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    await open();
    await type("Taxi R$30");
    expect(browser.text()).toContain("No rate available right now.");
    await enter();
    expect(browser.text()).toContain("We need a rate.");
    expect(saved).toHaveLength(0);
  });

  it("keeps a face tapped by hand while the words change", async () => {
    await open();
    await type("Dinner 90");
    await tap("Sam");
    expect(faces()).toEqual(["You", "Jules"]);
    await type("Dinner at the pier 90");
    expect(faces()).toEqual(["You", "Jules"]);
    await type("Dinner at the pier 90 with Sam");
    expect(faces()).toEqual(["You", "Sam"]);
  });

  it("follows who paid, from the line or the list", async () => {
    await open();
    await type("Sam paid 60 for lunch");
    expect(props(ending("-quick-payer")).value).toBe("person-sam");
    await type("Lunch 60");
    expect(props(ending("-quick-payer")).value).toBe("me");
    await choose(ending("-quick-payer"), "person-jules");
    await type("Lunch 60 not me");
    expect(faces()).toEqual(["Sam", "Jules"]);
    await enter();
    expect(saved[0].splits).toEqual([{ personId: "person-sam", owes: 3_000, paid: 0 }, { personId: "person-jules", owes: 3_000, paid: 6_000 }]);
  });

  it("says when a name or the payer cannot be left out", async () => {
    await open();
    await type("Lunch 60, not Priya");
    expect(browser.text()).toContain("Not sure who “Priya” is");
    expect(faces()).toEqual(["You", "Sam", "Jules"]);
    await type("Lunch 60, not me");
    expect(browser.text()).toContain("Whoever paid is always part of the split.");
    expect(faces()).toEqual(["You", "Sam", "Jules"]);
  });

  it("does not save half a cost", async () => {
    await open();
    await enter();
    expect(browser.text()).toContain("Say what it was for");
    await type("Dinner");
    await enter();
    expect(browser.text()).toContain("Add how much it was");
    await type("Dinner 240");
    await tap("Sam");
    await tap("Jules");
    await enter();
    expect(browser.text()).toContain("Pick at least two people");
    expect(saved).toHaveLength(0);
  });

  it("repeats an uneven split only for the same people", async () => {
    state.expenses = [past({
      groupId: "group-cabin", splitMethod: "percentage",
      splits: [{ personId: "me", owes: 6_000, paid: 10_000 }, { personId: "person-sam", owes: 4_000, paid: 0 }],
    })];
    await open({ groupId: "group-cabin" });
    await type("Groceries 50");
    expect(named("You").textContent).toContain("$30.00");
    expect(browser.text()).toContain("Split like the last cost here.");
    await click("Split evenly");
    expect(named("You").textContent).toContain("$25.00");
    await choose(ending("-quick-group"), "group-coast");
    expect(named("You").textContent).toContain("$16.67");
    expect(browser.text()).not.toContain("Split like the last cost here.");
  });

  it("does not repeat a cost one person covered alone", async () => {
    state.expenses = [past({ groupId: "group-cabin", splitMethod: "percentage", splits: [{ personId: "me", owes: 0, paid: 10_000 }, { personId: "person-sam", owes: 10_000, paid: 0 }] })];
    await open({ groupId: "group-cabin" });
    await type("Groceries 50");
    expect(named("Sam").textContent).toContain("$25.00");
  });

  it("carries everything into the full form", async () => {
    await open();
    await type("Sam paid R$240 for dinner, not Jules");
    await click("All details");
    expect(props(ending("-description")).value).toBe("Dinner");
    expect(props(ending("-amount")).value).toBe("240");
    expect(props(named("Currency")).value).toBe("BRL");
    expect(props(ending("-payer")).value).toBe("person-sam");
    expect(faces()).toEqual(["You", "Sam"]);
  });
});

describe("a line that was not saved", () => {
  it("comes back in the same group after closing by accident", async () => {
    await open();
    await type("Dinner 240, not Sam");
    await open({ groupId: "group-cabin" });
    expect(line()).toBe("");
    await open();
    expect(line()).toBe("Dinner 240, not Sam");
    expect(faces()).toEqual(["You", "Jules"]);
    expect(browser.text()).toContain("You didn't finish this one.");
    await click("Start over");
    expect(line()).toBe("");
    await open();
    expect(line()).toBe("");
  });

  it("is forgotten after saving, after Cancel and after signing out", async () => {
    await open();
    await type("Dinner 240");
    await enter();
    expect(unfinishedLine("local", "group-coast")).toBe("");
    await open();
    await type("Lunch 60");
    expect(unfinishedLine("local", "group-coast")).toBe("Lunch 60");
    await click("Cancel");
    expect(unfinishedLine("local", "group-coast")).toBe("");
    keepUnfinishedLine("local", "group-coast", "Taxi 30");
    keepUnfinishedLine("other", "group-coast", "Bus 5");
    forgetUnfinishedLines("local");
    expect(unfinishedLine("local", "group-coast")).toBe("");
    expect(unfinishedLine("other", "group-coast")).toBe("Bus 5");
  });

  it("moves with the cost to another group", async () => {
    await open();
    await type("Dinner 240");
    await choose(ending("-quick-group"), "group-cabin");
    expect([unfinishedLine("local", "group-coast"), unfinishedLine("local", "group-cabin")]).toEqual(["", "Dinner 240"]);
  });

  it("ignores damaged storage", () => {
    for (const value of ["{", "[]", "null", "3", '{"group-coast":7}']) {
      localStorage.setItem("fairshare:unfinished:local", value);
      expect(unfinishedLine("local", "group-coast")).toBe("");
    }
  });
});

describe("where a new cost belongs", () => {
  it("prefers the trip happening today, then the last group used", () => {
    expect(likelyGroupId(state, "me")).toBe("");
    state.expenses = [past({ groupId: "group-cabin" }), past({ groupId: "group-coast", createdBy: "person-sam", createdAt: 9 })];
    expect(likelyGroupId(state, "me")).toBe("group-cabin");
    const coast = state.groups.find((group) => group.id === "group-coast")!;
    Object.assign(coast, { startDate: yesterday(), endDate: today() });
    expect(likelyGroupId(state, "me")).toBe("group-coast");
    coast.status = "closed";
    expect(likelyGroupId(state, "me")).toBe("group-cabin");
    state.expenses = [past({ groupId: null })];
    expect(likelyGroupId(state, "me")).toBe("");
  });

  it("starts there when nothing else was chosen", async () => {
    state.expenses = [past({ groupId: "group-cabin" })];
    await open({});
    expect(props(ending("-quick-group")).value).toBe("group-cabin");
    await open({ friendId: "person-jules" });
    expect(props(ending("-quick-group")).value).toBe("");
    expect(faces()).toEqual(["You", "Jules"]);
  });
});
