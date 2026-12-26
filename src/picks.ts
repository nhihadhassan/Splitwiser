import type { Expense, ReceiptPick } from "./types.js";
import { hasOriginalSplits, isForeign, shareProportionally, splitsFromOriginals } from "./utils/currency.js";

export const MAX_PICKS = 100;
/** Divides evenly by every number of people up to 16, so sharing an item loses nothing. */
const FINE = 720_720;

/**
 * What everyone owes of `total`. An item is shared by whoever picked it, or by
 * everybody until someone does. Tax, service and discounts follow in proportion,
 * so the shares always add up to the total.
 */
export function sharesFromPicks(total: number, personIds: string[], picks: ReceiptPick[]): Map<string, number> {
  const weights = new Map(personIds.map((id) => [id, 0]));
  for (const { minor, by } of picks) {
    const picked = by.filter((id) => weights.has(id));
    const sharing = picked.length ? picked : personIds;
    for (const id of sharing) weights.set(id, weights.get(id)! + Math.floor((minor * FINE) / sharing.length));
  }
  const all = [...weights.values()];
  const shares = shareProportionally(total, all.some((weight) => weight > 0) ? all : all.map(() => 1));
  return new Map(personIds.map((id, index) => [id, shares[index]]));
}

/** The same cost with every share worked out again from its picks. */
export function withPickedShares(expense: Expense): Expense {
  const picks = expense.picks;
  if (!picks) return expense;
  const people = expense.splits.map((split) => split.personId);
  const tidy = picks.map(({ id, label, minor, by }) => ({ id, label, minor, by: [...new Set(by)].filter((person) => people.includes(person)) }));
  const abroad = isForeign(expense) && hasOriginalSplits(expense);
  const shares = sharesFromPicks(abroad ? expense.originalAmountMinor! : expense.amount, people, tidy);
  const splits = abroad
    ? splitsFromOriginals(expense.amount, expense.splits.map((split) => ({ ...split, owesOriginal: shares.get(split.personId)! })))
    : expense.splits.map((split) => ({ ...split, owes: shares.get(split.personId)! }));
  return { ...expense, picks: tidy, splitMethod: "exact", splits };
}
