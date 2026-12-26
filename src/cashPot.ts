import type { AppState, CurrencyCode } from "./types";
import { hasOriginalSplits, isForeign, normalizedCurrency } from "./utils/currency";

export interface CashPot {
  currency: CurrencyCode;
  put: number;
  spent: number;
  left: number;
  /** Whose cash it still is, most first. */
  holders: Array<{ personId: string; left: number }>;
}

/**
 * Cash taken out for everyone. It stays the money of whoever took it out, so
 * nobody owes anything until it is spent: a cost paid from the pot is a cost
 * that person paid. The pot itself is only a count of what should be left.
 */
export function cashPots(state: AppState, groupId: string): CashPot[] {
  const pots = new Map<string, Map<string, { put: number; spent: number }>>();
  const add = (currency: string, personId: string, key: "put" | "spent", minor: number) => {
    const people = pots.get(currency) ?? pots.set(currency, new Map()).get(currency)!;
    const person = people.get(personId) ?? people.set(personId, { put: 0, spent: 0 }).get(personId)!;
    person[key] += minor;
  };
  for (const item of state.tripItems ?? []) {
    if (item.groupId === groupId && item.kind === "cash" && item.priceMinor) add(normalizedCurrency(item.currency), item.createdBy, "put", item.priceMinor);
  }
  for (const expense of state.expenses) {
    if (expense.groupId !== groupId || expense.paidWith !== "pot") continue;
    const abroad = isForeign(expense) && hasOriginalSplits(expense);
    const currency = normalizedCurrency(abroad ? expense.originalCurrency : expense.homeCurrency);
    for (const split of expense.splits) {
      const paid = abroad ? split.paidOriginal ?? 0 : split.paid;
      if (paid) add(currency, split.personId, "spent", paid);
    }
  }
  return [...pots].map(([currency, people]) => {
    const holders = [...people].map(([personId, { put, spent }]) => ({ personId, left: put - spent })).sort((a, b) => b.left - a.left);
    const all = [...people.values()];
    return { currency, put: all.reduce((sum, item) => sum + item.put, 0), spent: all.reduce((sum, item) => sum + item.spent, 0), left: holders.reduce((sum, item) => sum + item.left, 0), holders };
  });
}

/** Whoever is furthest behind. Paying the next bill brings everyone closer without a transfer. */
export function paysNext(net: Map<string, number>, memberIds: string[]): string | null {
  const behind = memberIds.filter((id) => (net.get(id) ?? 0) < 0).sort((a, b) => net.get(a)! - net.get(b)!);
  return behind[0] ?? null;
}
