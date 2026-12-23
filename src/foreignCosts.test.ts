import { afterEach, describe, expect, it, vi } from "vitest";
import { validateMutation } from "../api/_lib/validation";
import { applyFinancialMutation } from "./domain";
import { fetchRate, rateRequestDate, savedRate } from "./fx";
import { createReconciliationWorkspace, expenseFromReconciliationTransaction, resizeExpenseAmount } from "./reconciliation";
import { seedState } from "./seed";
import type { AppState, Expense, ExpenseSplit, FxSnapshot } from "./types";
import { cardRate, convertMinor, parseRate, shareProportionally, splitsFromOriginals } from "./utils/currency";
import { formatMoney, splitByWeights, splitEqually } from "./utils/money";

const PEOPLE = ["me", "person-sam", "person-jules"];

function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (max: number) => Math.floor(next() * max), size: () => 1 + Math.floor(next() * 10 ** (1 + Math.floor(next() * 9))) };
}

/** Half-up conversion checked without the app's converter: the result is within half a cent. */
function isHalfUp(original: number, rate: string, result: number): boolean {
  const [whole, decimals = ""] = rate.split(".");
  const scale = 10n ** BigInt(decimals.length);
  const gap = 2n * (BigInt(result) * scale - BigInt(original) * BigInt(whole + decimals));
  return gap <= scale && gap > -scale;
}

function foreign(originalTotal: number, owes: number[], payers: number[], fx: FxSnapshot, id = "expense-abroad"): Expense {
  const amount = convertMinor(originalTotal, fx);
  return {
    id, description: "Dinner abroad", amount, category: "food", date: "2026-12-20", groupId: "group-coast",
    splitMethod: "exact", createdAt: 1, createdBy: "me", homeCurrency: "CAD", originalCurrency: "BRL",
    originalAmountMinor: originalTotal, fx,
    splits: splitsFromOriginals(amount, PEOPLE.map((personId, index) => ({ personId, owesOriginal: owes[index], paidOriginal: payers[index] }))),
  };
}

const add = (expense: Expense, state: AppState = seedState()) => applyFinancialMutation(state, { type: "addExpense", expense }, "me");
const update = (state: AppState, expense: Expense) => applyFinancialMutation(state, { type: "updateExpense", expense }, "me");
const stored = (state: AppState, id = "expense-abroad") => state.expenses.find((item) => item.id === id)!;
const manual = (rate: string): FxSnapshot => ({ rate, rateDate: "2026-12-20", source: "manual" });
const changeSplit = (expense: Expense, index: number, patch: Partial<ExpenseSplit>): Expense =>
  ({ ...expense, splits: expense.splits.map((split, at) => at === index ? { ...split, ...patch } : split) });

describe("costs entered in another currency", () => {
  it("shares home cents exactly and rejects any single tampered figure, over 1,000 random splits", () => {
    const rng = random(Number(process.env.MONEY_SEED ?? 20_261_223));
    const state = seedState();
    for (let run = 0; run < 1_000; run += 1) {
      const total = rng.size();
      const rate = `${rng.int(3)}.${String(1 + rng.int(999_999)).padStart(6, "0")}`;
      if (convertMinor(total, { rate }) === 0) continue;
      const owes = [
        () => splitEqually(total, 3),
        () => { const first = rng.int(total + 1); const second = rng.int(total - first + 1); return [first, second, total - first - second]; },
        () => splitByWeights(total, [50, 30, 20]),
        () => splitByWeights(total, [rng.int(4), rng.int(4), 1 + rng.int(4)]),
      ][run % 4]();
      const firstPaid = run % 2 ? total : rng.int(total + 1);
      const fx: FxSnapshot = { rate, rateDate: "2026-12-20", source: (["manual", "frankfurter"] as const)[run % 2] };
      const expense = foreign(total, owes, [firstPaid, total - firstPaid, 0], fx);
      const note = `run ${run}: ${JSON.stringify(expense)}`;

      expect(isHalfUp(total, rate, expense.amount), note).toBe(true);
      for (const [home, original] of [["owes", "owesOriginal"], ["paid", "paidOriginal"]] as const) {
        expect(expense.splits.reduce((sum, split) => sum + split[home], 0), note).toBe(expense.amount);
        for (const split of expense.splits) {
          const gap = BigInt(split[home]) * BigInt(total) - BigInt(expense.amount) * BigInt(split[original]!);
          expect(gap < BigInt(total) && gap > -BigInt(total), note).toBe(true);
          if (split[original] === 0) expect(split[home], note).toBe(0);
        }
      }
      expect(() => validateMutation({ type: "addExpense", expense }), note).not.toThrow();
      expect(() => add(expense, state), note).not.toThrow();

      const at = rng.int(3);
      for (const key of ["owes", "paid", "owesOriginal", "paidOriginal"] as const) {
        expect(() => add(changeSplit(expense, at, { [key]: expense.splits[at][key]! + 1 }), state), `${key} ${note}`).toThrow();
      }
      expect(() => add({ ...expense, originalAmountMinor: total + 1 }, state), note).toThrow();
      // One cent more everywhere at home still disagrees with the rate.
      const more = changeSplit(changeSplit({ ...expense, amount: expense.amount + 1 }, 0, { owes: expense.splits[0].owes + 1 }), 0, { owes: expense.splits[0].owes + 1, paid: expense.splits[0].paid + 1 });
      expect(() => add(more, state), note).toThrow(/rate and the CAD total/);
      const doubled = String(Number(rate) * 2 + 1);
      expect(() => add({ ...expense, fx: { ...fx, rate: doubled } }, state), note).toThrow(/rate and the CAD total/);
    }
  });

  it("finds a rate that lands on the charged amount for any pair", () => {
    const rng = random(7);
    const max = Number.MAX_SAFE_INTEGER;
    const pairs: Array<[number, number]> = [[1, 1], [1, max], [max, 1], [max, max], [max, max - 1], [3, 1], [1, 3], [999_999_999, 2]];
    for (let run = 0; run < 1_000; run += 1) pairs.push([rng.size() * (run % 3 ? 1 : 1_000_000), rng.size()]);
    for (const [original, home] of pairs) {
      const rate = cardRate(original, home);
      expect(isHalfUp(original, rate, home), `${original} -> ${home} at ${rate}`).toBe(true);
      expect(convertMinor(original, { rate })).toBe(home);
      expect(rate.length).toBeLessThanOrEqual(64);
    }
  });

  it("breaks ties by position and gives nothing to a zero share", () => {
    expect(shareProportionally(1, [1, 1, 1])).toEqual([1, 0, 0]);
    expect(shareProportionally(2, [0, 5, 5, 5])).toEqual([0, 1, 1, 0]);
    expect(shareProportionally(100, [1, 0, 2])).toEqual([33, 0, 67]);
  });

  it("reads typed rates with a comma or a point", () => {
    expect([parseRate("0,25"), parseRate(" 0.2538 "), parseRate("5")]).toEqual(["0.25", "0.2538", "5"]);
    expect(["", "0", "0,0", "1.234,5", "-1", "abc", "1e3"].map(parseRate)).toEqual(Array(7).fill(null));
  });

  it("writes reais with R$ and leaves dollars alone", () => {
    expect([formatMoney(1_250, "BRL"), formatMoney(-5, "BRL"), formatMoney(1_250), formatMoney(1_250, "USD")])
      .toEqual(["R$12.50", "-R$0.05", "$12.50", "USD 12.50"]);
  });

  const saved = () => add(foreign(10_000, [5_000, 3_000, 2_000], [10_000, 0, 0], manual("0.25")));

  it("refuses an edit from an app that drops the original shares", () => {
    const state = saved();
    const previous = stored(state);
    const oldTab = { ...previous, splits: previous.splits.map(({ personId, owes, paid }) => ({ personId, owes, paid })) };
    expect(() => update(state, oldTab)).toThrow(/Reload the app/);
    expect(() => applyFinancialMutation(state, { type: "updateLinkedExpense", expense: oldTab, reconciliation: state.reconciliation }, "me")).toThrow(/Reload the app/);
    // An old quick split moves dollars but carries the old reais along.
    const moved = { ...previous, splits: previous.splits.map((split, index) => ({ ...split, owes: index ? 0 : previous.amount })) };
    expect(() => update(state, moved)).toThrow(/don't match/);
  });

  it("refuses partial shares, shares on a home cost, and a missing rate", () => {
    const expense = foreign(10_000, [5_000, 3_000, 2_000], [10_000, 0, 0], manual("0.25"));
    expect(() => add(changeSplit(expense, 1, { paidOriginal: undefined }))).toThrow(/Every share/);
    expect(() => add({ ...expense, originalCurrency: "CAD" })).toThrow(/don't belong/);
    expect(() => add({ ...expense, fx: undefined })).toThrow(/needs an exchange rate/);
    expect(() => add({ ...expense, fx: { ...expense.fx!, source: "identity" } })).toThrow(/needs an exchange rate/);
    expect(() => validateMutation({ type: "addExpense", expense: { ...expense, fx: { ...expense.fx!, source: "guess" as "manual" } } })).toThrow(/invalid/);
  });

  it("switches back to the home currency cleanly", () => {
    const state = saved();
    const { fx: _fx, originalAmountMinor: _original, ...previous } = stored(state);
    const next = update(state, {
      ...previous, originalCurrency: "CAD",
      splits: previous.splits.map(({ personId, owes, paid }) => ({ personId, owes, paid })),
    });
    expect(stored(next)).toMatchObject({ originalCurrency: "CAD", originalAmountMinor: 2_500, fx: { rate: "1", source: "identity" } });
  });

  it("keeps an older foreign cost without shares editable", () => {
    const old: Expense = {
      ...foreign(10_000, [5_000, 3_000, 2_000], [10_000, 0, 0], manual("0.25")),
      splits: PEOPLE.map((personId, index) => ({ personId, owes: [1_250, 750, 500][index], paid: index ? 0 : 2_500 })),
    };
    const state = add(old);
    expect(stored(update(state, { ...stored(state), description: "Renamed" }))).toMatchObject({ description: "Renamed", originalCurrency: "BRL", originalAmountMinor: 10_000, fx: { rate: "0.25" } });
  });

  it("treats a new home amount from reconciliation as what the card charged", () => {
    const seed = seedState();
    seed.reconciliation.workspace = createReconciliationWorkspace(seed.reconciliation, [], seed.groups);
    const state = add(foreign(10_000, [5_000, 3_000, 2_000], [10_000, 0, 0], manual("0.25")), seed);
    const expense = stored(state);
    const resized = resizeExpenseAmount(expense, 2_613);
    expect(resized).toMatchObject({ amount: 2_613, originalAmountMinor: 10_000, fx: { source: "card" } });
    expect(resized.splits.map((split) => [split.owes, split.owesOriginal])).toEqual([[1_306, 5_000], [784, 3_000], [523, 2_000]]);
    expect(resizeExpenseAmount(expense, expense.amount)).toBe(expense);
    expect(() => update(state, resized)).not.toThrow();

    const workspace = state.reconciliation.workspace!;
    const line = workspace.transactions.find((item) => item.reference === expense.id)!;
    expect(line).toMatchObject({ currency: "BRL", originalAmountCents: 10_000, postedCadCents: 2_500 });
    const linked = expenseFromReconciliationTransaction(expense, { ...line, postedCadCents: 2_613 });
    expect(() => applyFinancialMutation(state, { type: "updateLinkedExpense", expense: linked, reconciliation: state.reconciliation }, "me")).not.toThrow();

    const home = update(state, {
      ...expense, originalCurrency: "CAD", originalAmountMinor: 2_500, fx: undefined,
      splits: expense.splits.map(({ personId, owes, paid }) => ({ personId, owes, paid })),
    });
    expect(home.reconciliation.workspace!.transactions.find((item) => item.reference === expense.id)).toMatchObject({ currency: "CAD", originalAmountCents: 2_500 });
  });
});

describe("remembered rates", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubStorage(rows = new Map<string, string>()) {
    vi.stubGlobal("localStorage", { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => void rows.set(key, value) });
    return rows;
  }
  const answer = (date: string, rate: string) => vi.fn(async (url: string) => {
    const query = new URL(url, "https://app.example").searchParams;
    return new Response(JSON.stringify({ base: query.get("base"), quote: query.get("quote"), date, rate, source: "frankfurter", fetchedAt: "2026-12-23T10:00:00.000Z" }));
  });

  it("saves the newest rate per pair and ignores damaged or mismatched rows", async () => {
    const rows = stubStorage();
    vi.stubGlobal("fetch", answer("2026-12-22", "0.26"));
    await fetchRate("BRL", "CAD", "2026-12-22");
    expect(savedRate("BRL", "CAD")).toMatchObject({ rate: "0.26", rateDate: "2026-12-22" });
    vi.stubGlobal("fetch", answer("2026-01-05", "0.99"));
    await fetchRate("BRL", "CAD", "2026-01-05");
    expect(savedRate("BRL", "CAD")?.rate).toBe("0.26");
    expect(savedRate("BRL", "USD")).toBeNull();
    rows.set("fairshare:fx:BRL:USD", rows.get("fairshare:fx:BRL:CAD")!);
    expect(savedRate("BRL", "USD")).toBeNull();
    for (const damaged of ["{", "null", "5", JSON.stringify({ base: "BRL", quote: "CAD", rate: "abc", rateDate: "2026-12-22", fetchedAt: "x" })]) {
      rows.set("fairshare:fx:BRL:CAD", damaged);
      expect(savedRate("BRL", "CAD")).toBeNull();
    }
  });

  it("survives blocked storage", async () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } });
    vi.stubGlobal("fetch", answer("2026-12-22", "0.26"));
    await expect(fetchRate("BRL", "CAD", "2026-12-22")).resolves.toMatchObject({ rate: "0.26" });
    expect(savedRate("BRL", "CAD")).toBeNull();
  });

  it("never asks for a future date and rejects an answer for another pair", async () => {
    stubStorage();
    const request = answer("2026-12-22", "0.26");
    vi.stubGlobal("fetch", request);
    await fetchRate("BRL", "CAD", "2999-01-01");
    expect(request.mock.calls[0][0]).toContain(`date=${rateRequestDate("2999-01-01")}`);
    expect(rateRequestDate("2999-01-01") < "2999-01-01").toBe(true);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ base: "USD", quote: "CAD", date: "2026-12-22", rate: "1.4" }))));
    await expect(fetchRate("BRL", "CAD", "2026-12-22")).rejects.toThrow();
  });
});
