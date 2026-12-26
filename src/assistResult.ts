import type { ParsedReceipt } from "./receiptOcr.js";
import type { ExpenseCategory } from "./types.js";
import { isValidCalendarDate } from "./utils/dates.js";
import { parseMoney } from "./utils/money.js";

export interface PlaceGuess { title: string; address?: string; category?: ExpenseCategory }

const CHARGES = ["tax", "tip", "discount", "fee"] as const;
const PLACES: ExpenseCategory[] = ["food", "drinks", "sightseeing", "activities", "shopping", "lodging", "other"];

const text = (value: unknown, limit: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "");
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object").slice(0, 100) : []);

/** Amounts arrive as printed. They are turned into cents by the same code as typed ones, never by the AI. */
function cents(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const minus = /^\s*[-−(]/.test(value);
  const amount = parseMoney(value.replace(/[-−()\s]/g, ""));
  return Number.isSafeInteger(amount) && amount <= 100_000_000 ? (minus ? -amount : amount) : null;
}

/** What the AI says is only a suggestion: known fields are kept, and the sum is worked out here. */
export function receiptFrom(value: unknown): ParsedReceipt {
  const said = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const lineItems = list(said.items).flatMap((item) => {
    const [description, amount] = [text(item.description, 120), cents(item.amount)];
    return description && amount !== null ? [{ description, cents: amount }] : [];
  });
  const charges = list(said.charges).flatMap((item) => {
    const [kind, amount] = [CHARGES.find((known) => known === item.kind), cents(item.amount)];
    return kind && amount ? [{ kind, cents: kind === "discount" ? -Math.abs(amount) : amount, line: text(item.label, 80) }] : [];
  });
  const total = cents(said.total);
  const subtotalCents = cents(said.subtotal);
  const extras = charges.reduce((sum, charge) => sum + charge.cents, 0);
  const sums = [lineItems.length ? lineItems.reduce((sum, item) => sum + item.cents, 0) : null, subtotalCents].flatMap((base) => (base === null ? [] : [base + extras]));
  const totalCents = total !== null && total > 0 ? total : null;
  const date = text(said.date, 10);
  return {
    merchant: text(said.merchant, 60),
    totalCents,
    date: isValidCalendarDate(date) ? date : null,
    totalCandidates: [],
    subtotalCents,
    charges,
    lineItems,
    sumCents: sums.find((sum) => sum === totalCents) ?? sums[0] ?? null,
    currency: said.currency === "BRL" ? "BRL" : null,
  };
}

export function placeFrom(value: unknown): PlaceGuess | null {
  const said = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const title = text(said.name, 120);
  if (!title) return null;
  const address = [text(said.address, 160), text(said.city, 60), text(said.country, 60)].filter(Boolean).join(", ");
  const category = PLACES.find((known) => known === said.category);
  return { title, ...(address && { address }), ...(category && { category }) };
}
