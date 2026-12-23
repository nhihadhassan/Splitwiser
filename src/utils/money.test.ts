import { describe, expect, it } from "vitest";
import { parseMoney, percentageInputsFromAmounts, splitByWeights } from "./money";

describe("editable split inputs", () => {
  it("keeps exact cent allocations when percentages are reopened for editing", () => {
    const amounts = [1_667, 3_334, 5_000];
    const total = amounts.reduce((sum, amount) => sum + amount, 0);
    const percentages = percentageInputsFromAmounts(amounts, total).map(Number);
    expect(percentages.reduce((sum, value) => sum + value, 0)).toBeCloseTo(100, 6);
    expect(splitByWeights(total, percentages)).toEqual(amounts);
  });

  it("represents a three-way cent split as exactly 100 percent", () => {
    const amounts = [3_334, 3_334, 3_333];
    const percentages = percentageInputsFromAmounts(amounts, 10_001).map(Number);
    expect(percentages.reduce((sum, value) => sum + value, 0)).toBeCloseTo(100, 6);
    expect(splitByWeights(10_001, percentages)).toEqual(amounts);
  });
});

describe("parseMoney in both decimal styles", () => {
  it.each([
    ["45,90", 4_590], ["45.90", 4_590], ["45,9", 4_590], ["45.9", 4_590],
    ["1.234,56", 123_456], ["1,234.56", 123_456], ["1.234", 123_400], ["1,234", 123_400],
    ["1.234.567,89", 123_456_789], ["1,234,567.89", 123_456_789],
    ["R$ 1.242,89", 124_289], ["R$\u00a01.242,89", 124_289], ["r$45,90", 4_590], ["$45.90", 4_590],
    ["45,90 $", 4_590], ["  45.90\u00a0", 4_590], ["12.", 1_200], ["12,", 1_200], [".50", 50], [",50", 50],
    ["12", 1_200], ["0", 0], ["0.01", 1], ["0,23", 23], ["1234567.89", 123_456_789], ["1.005", 100_500],
    ["0.29", 29], ["8,19", 819],
  ])("reads %j", (input, cents) => {
    expect(parseMoney(input)).toBe(cents);
  });

  it.each([
    "", " ", ".", ",", "$", "R$", "abc", "12a", "-5", "-$5", "$-5", "1,23,4", "1.2.3", "12,3456", "1.23.456",
    "1,234,56", "1.234.56", "1,234.567", "1.234,567", "1234,567", "1234.567,8", "1,23.45", "0,234", "0.234",
    "01.234", "1..5", "1 2", "1 234,56", "1e3", "0x10", "1,234.5.6", "45,90 reais", "99999999999999999",
  ])("refuses %j", (input) => {
    expect(parseMoney(input)).toBeNaN();
  });

  it("round-trips random cent values written in either style", () => {
    const seed = Number(process.env.MONEY_SEED ?? 20_270_106);
    let state = seed >>> 0;
    const random = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let run = 0; run < 3_000; run += 1) {
      const cents = Math.floor(random() * 10 ** (1 + Math.floor(random() * 12)));
      const digits = String(cents).padStart(3, "0");
      const whole = digits.slice(0, -2);
      const fraction = digits.slice(-2);
      for (const [thousands, decimal] of [[".", ","], [",", "."]]) {
        const groups: string[] = [];
        for (let end = whole.length; end > 0; end -= 3) groups.unshift(whole.slice(Math.max(0, end - 3), end));
        for (const integer of [whole, groups.join(thousands)]) {
          const forms = [`${integer}${decimal}${fraction}`];
          if (fraction[1] === "0") forms.push(`${integer}${decimal}${fraction[0]}`);
          if (fraction === "00") forms.push(integer);
          for (const text of forms) expect(parseMoney(text), `seed ${seed}, input ${text}`).toBe(cents);
        }
      }
    }
  });
});
