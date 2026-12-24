import { monthDay } from "./dates.js";
import type { AppState, CurrencyCode, Expense, ExpenseSplit, FxSnapshot, Group, Settlement } from "../types.js";

export const LEGACY_CURRENCY = "CAD" as const;

export function normalizedCurrency(value?: string): CurrencyCode {
  return /^[A-Za-z]{3}$/.test(value ?? "") ? value!.toUpperCase() : LEGACY_CURRENCY;
}

export function groupCurrency(defaultCurrency: AppState["defaultCurrency"], group?: Pick<Group, "homeCurrency">): CurrencyCode {
  return normalizedCurrency(group?.homeCurrency ?? defaultCurrency);
}

export function expenseCurrency(state: AppState, expense: Expense): CurrencyCode {
  return expense.homeCurrency
    ? normalizedCurrency(expense.homeCurrency)
    : groupCurrency(state.defaultCurrency, state.groups.find((group) => group.id === expense.groupId));
}

export function settlementCurrency(state: AppState, settlement: Settlement): CurrencyCode {
  return settlement.currency
    ? normalizedCurrency(settlement.currency)
    : groupCurrency(state.defaultCurrency, state.groups.find((group) => group.id === settlement.groupId));
}

/** Converts a finite decimal string to an integer fraction without Number math. */
export function decimalFraction(value: string): { numerator: bigint; denominator: bigint } {
  const match = value.trim().match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) throw new Error("FX rate must be a positive decimal.");
  const decimal = match[2] ?? "";
  const denominator = 10n ** BigInt(decimal.length);
  const numerator = BigInt(`${match[1]}${decimal}`);
  if (numerator <= 0n) throw new Error("FX rate must be positive.");
  return { numerator, denominator };
}

/** Banker's money is not appropriate here: deterministic half-up keeps a
 * one-cent conversion decision understandable and reproducible. */
export function convertMinor(amount: number, rate: Pick<FxSnapshot, "rate">): number {
  if (!Number.isSafeInteger(amount)) throw new Error("Amount must be an integer number of minor units.");
  const { numerator, denominator } = decimalFraction(rate.rate);
  const signed = BigInt(amount) * numerator;
  const positive = signed >= 0n;
  const absolute = positive ? signed : -signed;
  const rounded = (absolute * 2n + denominator) / (denominator * 2n);
  const result = positive ? rounded : -rounded;
  if (result > BigInt(Number.MAX_SAFE_INTEGER) || result < BigInt(Number.MIN_SAFE_INTEGER)) throw new Error("Converted amount is too large.");
  return Number(result);
}

export function identityFx(_currency: CurrencyCode, date: string): FxSnapshot {
  return { rate: "1", rateDate: date, source: "identity" };
}

/** Offered when entering a cost. All have 100 minor units, which formatMoney assumes. */
export const ENTRY_CURRENCIES: CurrencyCode[] = ["BRL", "USD", "EUR", "GBP", "CAD", "PEN", "MXN", "ARS", "COP"];

export function currencyPrefix(currency: CurrencyCode): string {
  return currency === "CAD" ? "$" : currency === "BRL" ? "R$" : `${currency} `;
}

/** For a list to choose from. */
export function currencyLabel(currency: CurrencyCode): string {
  return currency === "BRL" ? "R$ BRL" : currency === "CAD" ? "$ CAD" : currency;
}

/** "R$1 = $0.25383", for reading only. */
export function formatRate(rate: string, from: CurrencyCode, home: CurrencyCode): string {
  return `${currencyPrefix(from)}1 = ${currencyPrefix(home)}${Number(rate).toLocaleString("en-US", { maximumSignificantDigits: 5 })}`;
}

/** Where a saved rate came from, and its date. */
export function rateSource({ source, rateDate }: Pick<FxSnapshot, "source" | "rateDate">): string {
  const { month, day } = monthDay(rateDate);
  const date = `${month} ${day}`;
  if (source === "card") return `what the card charged, ${date}`;
  return source === "manual" ? `typed by hand, ${date}` : `rate from ${date}`;
}

/** The decimal rate at which `originalMinor` converts to exactly `homeMinor`. */
export function cardRate(originalMinor: number, homeMinor: number): string {
  if (![originalMinor, homeMinor].every((value) => Number.isSafeInteger(value) && value > 0)) throw new Error("Both amounts must be greater than zero.");
  const original = BigInt(originalMinor);
  // Enough digits always exist: once 10^digits exceeds the original, the error is under half a cent.
  for (let digits = 6; ; digits += 1) {
    const scaled = (BigInt(homeMinor) * 10n ** BigInt(digits) * 2n + original) / (original * 2n);
    const text = scaled.toString().padStart(digits + 1, "0");
    const rate = `${text.slice(0, -digits)}.${text.slice(-digits)}`;
    if (scaled > 0n && convertMinor(originalMinor, { rate }) === homeMinor) return rate;
  }
}

/** Shares `total` minor units in proportion to `weights`, exactly: largest remainder, ties by position. */
export function shareProportionally(total: number, weights: number[]): number[] {
  const sum = weights.reduce((running, weight) => running + BigInt(weight), 0n);
  if (sum === 0n) return weights.map(() => 0);
  const exact = weights.map((weight, index) => {
    const product = BigInt(total) * BigInt(weight);
    return { index, share: product / sum, remainder: product % sum };
  });
  let left = BigInt(total) - exact.reduce((running, part) => running + part.share, 0n);
  for (const part of [...exact].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1)) {
    if (left === 0n) break;
    part.share += 1n;
    left -= 1n;
  }
  return exact.map((part) => Number(part.share));
}

export function splitsFromOriginals(
  amount: number,
  originals: Array<Pick<ExpenseSplit, "personId" | "owesOriginal" | "paidOriginal">>,
): ExpenseSplit[] {
  const owes = shareProportionally(amount, originals.map((split) => split.owesOriginal ?? 0));
  const paid = shareProportionally(amount, originals.map((split) => split.paidOriginal ?? 0));
  return originals.map(({ personId, owesOriginal = 0, paidOriginal = 0 }, index) => ({
    personId, owes: owes[index], paid: paid[index], owesOriginal, paidOriginal,
  }));
}

/** Entered in a currency other than the one the group counts in. */
export function isForeign(expense: Pick<Expense, "originalCurrency" | "homeCurrency">): boolean {
  return Boolean(expense.originalCurrency) && normalizedCurrency(expense.originalCurrency) !== normalizedCurrency(expense.homeCurrency);
}

export function hasOriginalSplits(expense: Pick<Expense, "splits">): boolean {
  return expense.splits.some((split) => split.owesOriginal != null || split.paidOriginal != null);
}

/** A typed rate, "0,25" or "0.25"; null when it is not a positive decimal. */
export function parseRate(input: string): string | null {
  const text = input.trim().replace(",", ".");
  return /^\d{1,12}(\.\d{1,20})?$/.test(text) && /[1-9]/.test(text) ? text : null;
}
