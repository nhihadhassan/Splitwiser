/** All amounts are stored as integer cents. */
import { currencyPrefix } from "./currency.js";

let masked = false;
export const HIDDEN_AMOUNT = "•••";
export function maskAmounts(on: boolean) { masked = on; }

/** For showing. Gives dots while the person is hiding amounts. */
export const formatMoney = (cents: number, currency = "CAD"): string => masked ? HIDDEN_AMOUNT : exactMoney(cents, currency);

/** Hides the amounts inside a sentence that was written earlier. */
export const maskText = (text: string): string => masked ? text.replace(/-?(?:[A-Z]{0,3}\$|[A-Z]{3}\s?|[€£¥]\s?)?\d[\d,]*\.\d{2}(?!\d)/g, HIDDEN_AMOUNT) : text;

/** Always the real amount: for saving, and for screens where it is being typed or paid. */
export function exactMoney(cents: number, currency = "CAD"): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}${currencyPrefix(currency)}${dollars.toLocaleString("en-US")}.${rem.toString().padStart(2, "0")}`;
}

/** Optional currency sign around a typed amount. */
const CURRENCY_PREFIX = /^(?:R\$|CA\$|C\$|\$)\s*/i;
const CURRENCY_SUFFIX = /\s*\$$/;
/** No thousands separators: "45", "45,9", ".50", "12.". */
const PLAIN_AMOUNT = /^(\d*)(?:[.,](\d{0,2}))?$/;
/** One kind of thousands separator before groups of three; any decimal uses the other kind. */
const GROUPED_AMOUNT = /^([1-9]\d{0,2}(?:([.,])\d{3})(?:\2\d{3})*)(?:(?!\2)[.,](\d{0,2}))?$/;

/** Parse a typed amount ("45.90", "1.234,56", "R$ 45,90") into cents; returns NaN when invalid or unclear. */
export function parseMoney(input: string): number {
  const trimmed = input.trim().replace(CURRENCY_PREFIX, "").replace(CURRENCY_SUFFIX, "");
  const match = PLAIN_AMOUNT.exec(trimmed);
  const grouped = match ? null : GROUPED_AMOUNT.exec(trimmed);
  const whole = match ? match[1] : grouped?.[1].replace(/[.,]/g, "");
  const fraction = (match ? match[2] : grouped?.[3]) ?? "";
  if (whole === undefined || whole + fraction === "") return NaN;
  // Joining the digits avoids multiplying a floating-point number.
  const cents = Number(whole + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : NaN;
}

/** Convert cents to an editable dollar string. */
export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

/**
 * Split `total` cents into `count` parts that differ by at most one cent
 * and sum exactly to the total.
 */
export function splitEqually(total: number, count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor(total / count);
  const remainder = total - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < remainder ? 1 : 0));
}

/**
 * Distribute `total` cents proportionally to `weights`, correcting rounding
 * drift so the result sums exactly to the total.
 */
export function splitByWeights(total: number, weights: number[]): number[] {
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / weightSum);
  const floored = raw.map(Math.floor);
  let leftover = total - floored.reduce((a, b) => a + b, 0);
  // hand out the leftover cents to the largest fractional parts
  const order = raw
    .map((value, i) => ({ frac: value - Math.floor(value), i }))
    .sort((a, b) => b.frac - a.frac);
  const result = [...floored];
  for (const { i } of order) {
    if (leftover <= 0) break;
    result[i] += 1;
    leftover -= 1;
  }
  return result;
}

/** Recreate editable percentages from exact minor-unit allocations without
 * turning a saved 3-way split into 99% or 101% after rounding. */
export function percentageInputsFromAmounts(amounts: number[], total: number): string[] {
  if (total <= 0 || amounts.length === 0 || amounts.some((amount) => amount < 0)) {
    return amounts.map(() => "0");
  }
  const values = amounts.map((amount) => Number(((amount / total) * 100).toFixed(6)));
  values[values.length - 1] = Number((100 - values.slice(0, -1).reduce((sum, value) => sum + value, 0)).toFixed(6));
  return values.map((value) => String(value));
}
