import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AddExpenseModal } from "./components/AddExpenseModal";
import { ExpenseList } from "./components/ExpenseList";
import { applyFinancialMutation } from "./domain";
import { useRefreshRates } from "./fx";
import { seedState } from "./seed";
import { installBrowser, type TestElement } from "./testing/browser";
import type { AppState, Expense, FxSnapshot } from "./types";
import { splitsFromOriginals } from "./utils/currency";

const store = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("./store", () => ({ useStore: () => store.current, uid: () => "expense-new-1" }));
vi.mock("./components/SocialThread", () => ({ SocialThread: () => null }));

let browser: ReturnType<typeof installBrowser>;
let root: Root;
let dispatched: Expense[];
let rows: Map<string, string>;
let state: AppState;
/** Rate requests wait here until a test answers them. */
let requests: Array<{ base: string; date: string; answer: (rate: string, date?: string) => Promise<void>; fail: () => Promise<void> }>;

const settle = () => act(async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });

beforeEach(() => {
  browser = installBrowser();
  root = createRoot(browser.root);
  dispatched = [];
  rows = new Map();
  requests = [];
  state = seedState();
  state.expenses = [];
  vi.stubGlobal("localStorage", { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => void rows.set(key, value) });
  vi.stubGlobal("fetch", vi.fn((url: string) => new Promise<Response>((resolve, reject) => {
    const query = new URL(url, "https://app.example").searchParams;
    const [base, quote, asked] = ["base", "quote", "date"].map((key) => query.get(key)!);
    requests.push({
      base,
      date: asked,
      answer: async (rate, date = "2026-12-22") => { resolve(new Response(JSON.stringify({ base, quote, date, rate, source: "frankfurter", fetchedAt: "2026-12-23T10:00:00.000Z" }))); await settle(); },
      fail: async () => { reject(new TypeError("offline")); await settle(); },
    });
  })));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const nodes = (node: TestElement = (document.body as unknown as TestElement)): TestElement[] => [node, ...node.childNodes.flatMap(nodes)];
const props = (node: TestElement) => node[Object.keys(node).find((key) => key.startsWith("__reactProps$"))!] as Record<string, any>;
const named = (name: string) => nodes().find((node) => node.getAttribute("aria-label") === name)!;
const ending = (suffix: string) => nodes().find((node) => node.getAttribute("id")?.endsWith(suffix))!;
const labelled = (text: string) => nodes(nodes().find((node) => node.nodeName === "LABEL" && node.textContent.startsWith(text))!).find((node) => node.nodeName === "INPUT")!;
const change = async (node: TestElement, value: string | boolean) => {
  await act(async () => props(node).onChange({ target: typeof value === "string" ? { value } : { checked: value } }));
};
const click = async (label: string) => { await act(async () => browser.click(label)); await settle(); };
const amount = (value: string) => change(ending("-amount"), value);
const currency = (value: string) => change(named("Currency"), value);
const chosen = () => props(named("Currency")).value as string;

async function open(expense?: Expense) {
  store.current = {
    state, currentPersonId: "me", session: { accountId: "local" }, peopleById: new Map(state.people.map((person) => [person.id, person])),
    photos: { waiting: [], problems: {} },
    saveExpense: async (action: { expense: Expense }) => { dispatched.push(action.expense); },
  };
  await act(async () => root.render(<MemoryRouter><AddExpenseModal onClose={() => undefined} groupId="group-coast" expense={expense} /></MemoryRouter>));
  if (browser.text().includes("All details")) await click("All details");
}

async function save() {
  await click("Save");
  const record = dispatched[dispatched.length - 1];
  // Whatever the form builds, the server's own rules must accept.
  if (record) {
    const exists = state.expenses.some((item) => item.id === record.id);
    applyFinancialMutation(state, { type: exists ? "updateExpense" : "addExpense", expense: record }, "me");
  }
  return record;
}

const describeIt = async () => change(ending("-description"), "Supper");

function reais(fx: FxSnapshot = { rate: "0.25", rateDate: "2026-12-20", source: "frankfurter" }): Expense {
  return {
    id: "expense-reais", description: "Supper", amount: 2_500, category: "food", date: "2026-12-20", groupId: "group-coast",
    splitMethod: "exact", createdAt: 5, createdBy: "me", homeCurrency: "CAD", originalCurrency: "BRL", originalAmountMinor: 10_000, fx,
    splits: splitsFromOriginals(2_500, [
      { personId: "me", owesOriginal: 5_000, paidOriginal: 10_000 },
      { personId: "person-sam", owesOriginal: 3_000, paidOriginal: 0 },
      { personId: "person-jules", owesOriginal: 2_000, paidOriginal: 0 },
    ]),
  };
}

describe("entering a cost in reais", () => {
  it("converts at the fetched rate and saves both currencies", async () => {
    await open();
    expect(chosen()).toBe("CAD");
    await describeIt();
    await currency("BRL");
    await amount("100,00");
    expect(browser.text()).toContain("Getting the rate");
    await click("Save");
    expect(browser.text()).toContain("Still getting the rate");
    await requests[0].answer("0.25383");
    expect(browser.text()).toContain("$25.38 · R$1 = $0.25383 · rate from Dec 22");
    const record = await save();
    expect(record).toMatchObject({ amount: 2_538, originalCurrency: "BRL", originalAmountMinor: 10_000, homeCurrency: "CAD", fx: { rate: "0.25383", source: "frankfurter" } });
    expect(record.splits.map((split) => split.owesOriginal)).toEqual([3_334, 3_333, 3_333]);
    expect(record.splits.reduce((sum, split) => sum + split.owes, 0)).toBe(2_538);
  });

  it("starts in the currency of the person's last cost in the group", async () => {
    state.expenses = [reais(), { ...reais(), id: "theirs", createdAt: 9, createdBy: "person-sam", originalCurrency: "USD" }];
    await open();
    expect(chosen()).toBe("BRL");
    await change(ending("-group"), "group-cabin");
    expect(chosen()).toBe("CAD");
  });

  it("never changes the currency under a typed amount", async () => {
    await open();
    await amount("100");
    // Someone's cost in reais arrives while the form is open.
    state = { ...state, expenses: [{ ...reais(), createdBy: "person-sam" }] };
    await open();
    expect(chosen()).toBe("CAD");
    await change(ending("-group"), "group-cabin");
    await change(ending("-group"), "group-coast");
    expect(chosen()).toBe("CAD");
  });

  it("asks for the rate again when the phone is back online", async () => {
    let online = () => undefined as void;
    vi.spyOn(window, "addEventListener").mockImplementation((type: string, listener: unknown) => { if (type === "online") online = listener as () => void; });
    await open();
    await currency("BRL");
    await amount("100");
    await requests[0].fail();
    expect(browser.text()).toContain("No rate available right now");
    await act(async () => { online(); });
    await requests[1].answer("0.25");
    expect(browser.text()).toContain("$25.00 · R$1 = $0.25");
  });

  it("ignores a late answer for a currency no longer chosen", async () => {
    await open();
    await currency("BRL");
    await amount("100");
    await currency("USD");
    await requests[1].answer("1.4");
    await requests[0].answer("0.25");
    expect(browser.text()).toContain("$140.00 · USD 1 = $1.4");
  });

  it("uses the last known rate offline", async () => {
    rows.set("fairshare:fx:BRL:CAD", JSON.stringify({ base: "BRL", quote: "CAD", rate: "0.2", rateDate: "2026-12-20", fetchedAt: "2026-12-20T00:00:00.000Z" }));
    await open();
    await describeIt();
    await currency("BRL");
    await amount("100");
    await requests[0].fail();
    expect(browser.text()).toContain("$20.00 · R$1 = $0.2 · Last known rate from Dec 20");
    expect(await save()).toMatchObject({ amount: 2_000, fx: { rate: "0.2", rateDate: "2026-12-20" } });
  });

  it("asks for the card amount or a rate when there is none", async () => {
    await open();
    await describeIt();
    await currency("BRL");
    await amount("100");
    await requests[0].fail();
    expect(browser.text()).toContain("No rate available right now");
    expect(await save()).toBeUndefined();
    expect(browser.text()).toContain("We need a rate");
    await click("Type the rate");
    await change(labelled("R$ 1 in CAD"), "0,27");
    expect(await save()).toMatchObject({ amount: 2_700, fx: { rate: "0.27", source: "manual" } });
  });

  it("lands exactly on what the card charged", async () => {
    await open();
    await describeIt();
    await currency("BRL");
    await amount("99,90");
    await click("My card charged");
    await change(labelled("Card charged (CAD)"), "26.13");
    expect(await save()).toMatchObject({ amount: 2_613, originalAmountMinor: 9_990, fx: { source: "card" } });
  });

  it("rejects an amount worth less than one cent at home", async () => {
    await open();
    await describeIt();
    await currency("BRL");
    await amount("0.01");
    await requests[0].answer("0.25");
    expect(await save()).toBeUndefined();
    expect(browser.text()).toContain("less than one cent");
  });

  it("adds the couvert for each person after the 10%, and never charges the 10% on it", async () => {
    await open();
    await currency("BRL");
    await requests[0].answer("0.25");
    await change(ending("-description"), "Dinner");
    await amount("300");
    await change(labelled("10% serviço"), true);
    await change(labelled("Couvert per person"), "15");
    expect(browser.text()).toContain("Total with service and couvert: R$375.00");
    await click("Save");
    expect(dispatched[0].originalAmountMinor).toBe(37_500);
    expect(dispatched[0].splits.map((split) => split.owesOriginal)).toEqual([12_500, 12_500, 12_500]);
    expect(dispatched[0].splits.reduce((sum, split) => sum + split.owes, 0)).toBe(dispatched[0].amount);
  });

  it("pays from the cash pot as whoever took the cash out", async () => {
    state.tripItems = [{ id: "cash", groupId: "group-coast", kind: "cash", title: "Cash", priceMinor: 50_000, currency: "CAD", votes: [], doneBy: [], createdBy: "person-sam", createdAt: 1 }];
    await open();
    await change(ending("-description"), "Beach chairs");
    await amount("30");
    await click("Cash pot");
    await click("Save");
    expect(dispatched[0].paidWith).toBe("pot");
    expect(dispatched[0].splits.find((split) => split.paid)).toMatchObject({ personId: "person-sam", paid: 3_000 });
  });

  it("adds 10% serviço, shared in proportion to exact shares", async () => {
    await open();
    await describeIt();
    await currency("BRL");
    await amount("100,05");
    await change(labelled("10% serviço"), true);
    await requests[0].answer("0.25");
    expect(browser.text()).toContain("Total with service: R$110.06");
    await click("Exact amounts");
    await change(named("Alex exact amount"), "50.05");
    await change(named("Sam exact amount"), "30");
    await change(named("Jules exact amount"), "20");
    const record = await save();
    expect(record).toMatchObject({ originalAmountMinor: 11_006, amount: 2_752 });
    expect(record.splits.map((split) => split.owesOriginal)).toEqual([5_506, 3_300, 2_200]);
    expect(record.splits[0].paidOriginal).toBe(11_006);
  });

  it("keeps the saved rate and shares when editing, until asked for a new rate", async () => {
    const expense = reais();
    state.expenses = [expense];
    await open(expense);
    expect([chosen(), props(ending("-amount")).value]).toEqual(["BRL", "100.00"]);
    expect(requests).toHaveLength(0);
    expect(browser.text()).toContain("$25.00 · R$1 = $0.25 · rate from Dec 20");
    expect(await save()).toMatchObject({ amount: 2_500, fx: expense.fx, splits: expense.splits });
    await act(async () => root.unmount());
    root = createRoot(browser.root);
    await open(expense);
    await amount("200");
    expect(browser.text()).toContain("$50.00 · R$1 = $0.25");
    await click("Use the rate for this date");
    expect(requests[0].date).toBe("2026-12-20");
    await requests[0].answer("0.3", "2026-12-18");
    expect(browser.text()).toContain("$60.00 · R$1 = $0.3 · rate from Dec 18");
  });

  it("reopens a card cost with the charged amount", async () => {
    const expense = reais({ rate: "0.250000", rateDate: "2026-12-20", source: "card" });
    state.expenses = [expense];
    await open(expense);
    expect(props(labelled("Card charged (CAD)")).value).toBe("25.00");
    expect(await save()).toMatchObject({ amount: 2_500, fx: expense.fx });
  });

  it("switches an edit back to dollars without leftovers", async () => {
    const expense = reais();
    state.expenses = [expense];
    await open(expense);
    await currency("CAD");
    const record = await save();
    expect(record).toMatchObject({ amount: 10_000, originalCurrency: "CAD", originalAmountMinor: 10_000, fx: { source: "identity" } });
    expect(record.splits.every((split) => split.owesOriginal === undefined && split.paidOriginal === undefined)).toBe(true);
  });

  it("opens an older foreign cost in dollars and leaves its originals", async () => {
    const expense: Expense = { ...reais(), splits: reais().splits.map(({ personId, owes, paid }) => ({ personId, owes, paid })) };
    state.expenses = [expense];
    await open(expense);
    expect([chosen(), props(ending("-amount")).value]).toEqual(["CAD", "25.00"]);
    expect(await save()).toMatchObject({ amount: 2_500, originalCurrency: "BRL", originalAmountMinor: 10_000, fx: expense.fx });
  });
});

describe("foreign costs in the list", () => {
  it("shows both currencies and quick-splits the reais first", async () => {
    state.expenses = [reais()];
    store.current = {
      state, currentPersonId: "me", peopleById: new Map(state.people.map((person) => [person.id, person])),
      dispatch: (action: { expense: Expense }) => dispatched.push(action.expense),
      photos: { waiting: [], problems: {} },
    };
    await act(async () => root.render(<ExpenseList expenses={state.expenses} settlements={[]} emptyMessage="None" />));
    await act(async () => props(nodes().find((node) => node.getAttribute("class") === "expense-row" || node.className === "expense-row")!).onClick());
    expect(browser.text()).toContain("Entered as R$100.00 · R$1 = $0.25 · rate from Dec 20");
    expect(browser.text()).toContain("$12.50 (R$50.00)");
    await click("Split evenly");
    expect(dispatched[0].splits.map((split) => [split.owes, split.owesOriginal, split.paid])).toEqual([[834, 3_334, 2_500], [833, 3_333, 0], [833, 3_333, 0]]);
    expect(() => applyFinancialMutation(state, { type: "updateExpense", expense: dispatched[0] }, "me")).not.toThrow();
  });
});

describe("refreshing remembered rates", () => {
  it("asks once for a foreign pair whose saved rate is old, and not at all otherwise", async () => {
    function Probe({ expenses }: { expenses: Expense[] }) { useRefreshRates(expenses); return null; }
    await act(async () => root.render(<Probe expenses={seedState().expenses} />));
    expect(requests).toHaveLength(0);
    await act(async () => root.render(<Probe expenses={[reais()]} />));
    await act(async () => root.render(<Probe expenses={[reais(), { ...reais(), id: "again" }]} />));
    expect(requests.map((request) => request.base)).toEqual(["BRL"]);
    await requests[0].answer("0.25");
    expect(rows.has("fairshare:fx:BRL:CAD")).toBe(true);
  });
});
