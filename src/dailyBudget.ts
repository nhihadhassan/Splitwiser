import type { DailyBudget, Expense, Group } from "./types";
import { normalizeExpenseCategory } from "./utils/categories";
import { isValidCalendarDate, nightsBetween } from "./utils/dates";

/** What a day costs once flights and stays are paid. */
export const BUDGET_PARTS = [
  { id: "food", label: "Food" },
  { id: "transit", label: "Getting around" },
  { id: "drinks", label: "Water and drinks" },
  { id: "activities", label: "Things to do" },
  { id: "other", label: "Anything else" },
] as const satisfies readonly { id: DailyBudget["amounts"][number]["category"]; label: string }[];

/**
 * A lean day for one person in Rio, in centavos: two simple meals and a coffee,
 * two metro rides, water and a beer.
 * Numbeo, 14 December 2026, and the MetrôRio fare of R$ 7.90, rounded up.
 */
export const RIO_DAY = { food: 110_00, transit: 20_00, drinks: 25_00 };

export const isBrazil = (name: string) => /\b(brazil|brasil|rio de janeiro|rio)\b/i.test(name);

export const budgetTotal = (budget?: DailyBudget): number => (budget?.amounts ?? []).reduce((sum, { amountMinor }) => sum + amountMinor, 0);

/** Both the first and the last day count. */
export function tripDayCount(group: Pick<Group, "startDate" | "endDate">): number {
  const { startDate, endDate } = group;
  if (!startDate || !endDate || !isValidCalendarDate(startDate) || !isValidCalendarDate(endDate) || endDate < startDate) return 0;
  return nightsBetween(startDate, endDate) + 1;
}

/** One person's share of a day's costs, in the trip's own currency. Flights and stays are not daily costs. */
export function spentOn(date: string, expenses: Expense[], personId: string): number {
  return expenses.reduce((sum, expense) => {
    if (expense.date !== date || ["flights", "lodging"].includes(normalizeExpenseCategory(expense.category, expense.description))) return sum;
    return sum + (expense.splits.find((split) => split.personId === personId)?.owes ?? 0);
  }, 0);
}

