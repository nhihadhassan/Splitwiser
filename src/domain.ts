import { isPayPalName } from "./utils/payPal.js";
import type {
  AppState,
  Expense,
  FinancialActivityEvent,
  FinancialMutation,
  Group,
  MutationCommand,
  ReceiptAttachment,
  Person,
  Settlement,
  TripItem,
} from "./types.js";
import {
  removeExpenseFromReconciliation,
  syncExpenseToReconciliation,
  tripIdForGroup,
} from "./reconciliation.js";
import { withPickedShares } from "./picks.js";
import { convertMinor, hasOriginalSplits, identityFx, normalizedCurrency } from "./utils/currency.js";
import { buildLedger, rawDebts, simplifyDebts } from "./utils/balances.js";
import { isValidCalendarDate } from "./utils/dates.js";

const ACTIVITY_LIMIT = 1_000;

/** An item saved before change ids existed. */
export const NO_CHANGE_ID = "none";

/**
 * add: new items, so two never collide. item: checked against the one item it
 * changes. strict: needs the latest ledger, and is never moved onto a newer one.
 */
export type MutationKind = "add" | "item" | "strict";

export const MUTATION_KINDS: Record<FinancialMutation["type"], MutationKind> = {
  addExpense: "add",
  addSettlement: "add",
  pickItems: "add",
  confirmSettlement: "add",
  setPayPal: "add",
  addPerson: "add",
  addGroup: "add",
  attachReceipt: "add",
  addTripItems: "add",
  setTripMarks: "add",
  updateTripItem: "item",
  deleteTripItem: "item",
  updateExpense: "item",
  updateGroup: "item",
  deleteExpense: "item",
  deleteSettlement: "item",
  // Removes every cost in the group, including ones the person has not seen.
  deleteGroup: "strict",
  setTripStatus: "strict",
  // These replace the reconciliation records as a whole.
  updateReconciliation: "strict",
  updateLinkedExpense: "strict",
};

/** An edit built without the change it started from is as strict as before. */
export function kindOf(command: Pick<MutationCommand, "mutation" | "basedOnChangeId">): MutationKind {
  const kind = MUTATION_KINDS[command.mutation.type];
  return kind === "item" && command.basedOnChangeId === undefined ? "strict" : kind;
}

type ItemRef = { collection: "expenses" | "groups" | "settlements" | "tripItems"; id: string };
type LedgerItem = Expense | Group | Settlement | TripItem;

/** The existing item a change edits or removes. */
export function targetOf(mutation: FinancialMutation): ItemRef | null {
  switch (mutation.type) {
    case "updateExpense":
    case "updateLinkedExpense": return { collection: "expenses", id: mutation.expense.id };
    case "deleteExpense":
    case "pickItems":
    case "attachReceipt": return { collection: "expenses", id: mutation.expenseId };
    case "updateGroup": return { collection: "groups", id: mutation.group.id };
    case "deleteSettlement": return { collection: "settlements", id: mutation.settlementId };
    case "updateTripItem": return { collection: "tripItems", id: mutation.item.id };
    case "deleteTripItem": return { collection: "tripItems", id: mutation.itemId };
    default: return null;
  }
}

export function itemFor(state: AppState, mutation: FinancialMutation): LedgerItem | undefined {
  const target = targetOf(mutation);
  if (!target) return undefined;
  return (state[target.collection] as LedgerItem[] | undefined)?.find((item) => item.id === target.id);
}

/** The change id an edit of this item would be built on. Undefined when the item is gone. */
export function changeIdOf(state: AppState, mutation: FinancialMutation): string | undefined {
  const item = itemFor(state, mutation);
  return item ? item.lastChangeId ?? NO_CHANGE_ID : undefined;
}

/**
 * The receipt a cost has after an edit. Photos arrive separately, so the edit may
 * have been made on a version without this one, or with the one it replaced.
 */
export function receiptAfterEdit(
  mutation: Extract<FinancialMutation, { type: "updateExpense" | "updateLinkedExpense" }>,
  previous: ReceiptAttachment | undefined,
): ReceiptAttachment | undefined {
  const { receipt } = mutation.expense;
  if (!previous || receipt?.id === previous.id) return receipt;
  if (receipt) return receipt.createdAt < previous.createdAt ? previous : receipt;
  return mutation.type === "updateExpense" && mutation.removedReceiptId === previous.id ? undefined : previous;
}

/** Picks made since the edit was opened stay with their items. */
function picksAfterEdit(submitted: Expense, previous: Expense): Expense["picks"] {
  const known = new Map(previous.picks?.map((pick) => [pick.id, pick.by]));
  return submitted.picks?.map((pick) => ({ ...pick, by: known.get(pick.id) ?? pick.by }));
}

/** Only the applied change may set lastChangeId; a value in the payload is ignored. */
function stamped<T extends { lastChangeId?: string }>(item: T, changeId: string | undefined, previous?: { lastChangeId?: string }): T {
  const { lastChangeId: _ignored, ...rest } = item;
  const id = changeId ?? previous?.lastChangeId;
  return (id ? { ...rest, lastChangeId: id } : rest) as T;
}

export function isBalancedExpense(expense: Expense): boolean {
  if (!Number.isInteger(expense.amount) || expense.amount <= 0) return false;
  if (expense.splits.length < 2) return false;
  const participantIds = new Set(expense.splits.map((split) => split.personId));
  if (participantIds.size !== expense.splits.length) return false;
  if (expense.splits.some((split) => !Number.isInteger(split.owes) || !Number.isInteger(split.paid) || split.owes < 0 || split.paid < 0)) {
    return false;
  }
  const owed = expense.splits.reduce((sum, split) => sum + split.owes, 0);
  const paid = expense.splits.reduce((sum, split) => sum + split.paid, 0);
  return owed === expense.amount && paid === expense.amount;
}

function validateExpenseReferences(state: AppState, expense: Expense): void {
  const people = new Set(state.people.map((person) => person.id));
  if (expense.splits.some((split) => !people.has(split.personId))) throw new Error("Expense participant was not found.");
  if (expense.groupId) {
    const group = state.groups.find((item) => item.id === expense.groupId);
    if (!group) throw new Error("Expense group was not found.");
    if (expense.splits.some((split) => !group.memberIds.includes(split.personId))) throw new Error("Expense participant does not belong to the group.");
    const homeCurrency = normalizedCurrency(group.homeCurrency ?? state.defaultCurrency);
    if (expense.homeCurrency && normalizedCurrency(expense.homeCurrency) !== homeCurrency) throw new Error("Expense home currency must match its group.");
  }
  if (expense.originalAmountMinor != null && (!Number.isInteger(expense.originalAmountMinor) || expense.originalAmountMinor <= 0)) throw new Error("Original amount must be a positive number of minor units.");
  if (expense.fx && !/^\d+(?:\.\d+)?$/.test(expense.fx.rate)) throw new Error("Expense FX rate is invalid.");
}

/** Shares typed in another currency must agree with the rate, the total and the home-currency shares. */
function validateOriginalSplits(submitted: Expense, home: string, original: string, originalTotal: number, previous?: Expense): void {
  const present = hasOriginalSplits(submitted);
  if (original === home) {
    if (present) throw new Error(`Shares in another currency don't belong on a cost entered in ${home}.`);
    return;
  }
  if (!present) {
    // An app opened before this change would save new CAD shares beside the old original ones.
    if (previous && hasOriginalSplits(previous)) throw new Error("This cost was entered in another currency. Reload the app to edit it.");
    return;
  }
  const valid = (value: number | undefined) => Number.isSafeInteger(value) && value! >= 0;
  if (!submitted.splits.every((split) => valid(split.owesOriginal) && valid(split.paidOriginal))) {
    throw new Error(`Every share needs its amount in ${original}.`);
  }
  for (const key of ["owesOriginal", "paidOriginal"] as const) {
    if (submitted.splits.reduce((sum, split) => sum + split[key]!, 0) !== originalTotal) throw new Error(`The ${original} shares don't add up to the total.`);
  }
  if (!submitted.fx || submitted.fx.source === "identity") throw new Error(`This cost needs an exchange rate from ${original} to ${home}.`);
  if (convertMinor(originalTotal, submitted.fx) !== submitted.amount) throw new Error(`The exchange rate and the ${home} total don't match.`);
  const total = BigInt(originalTotal);
  const proportional = (share: number, originalShare: number) => {
    const gap = BigInt(share) * total - BigInt(submitted.amount) * BigInt(originalShare);
    return (gap < 0n ? -gap : gap) < total;
  };
  if (!submitted.splits.every((split) => proportional(split.owes, split.owesOriginal!) && proportional(split.paid, split.paidOriginal!))) {
    throw new Error(`The ${home} shares don't match the ${original} shares.`);
  }
}

/** `kept` is the earlier version, when its original amount and rate still apply. */
function resolveCurrencies(state: AppState, expense: Expense, previous: Expense) {
  const homeCurrency = normalizedCurrency(expense.homeCurrency ?? previous.homeCurrency ?? state.defaultCurrency);
  const originalCurrency = normalizedCurrency(expense.originalCurrency ?? previous.originalCurrency ?? homeCurrency);
  const kept = originalCurrency === normalizedCurrency(previous.originalCurrency ?? homeCurrency) ? previous : undefined;
  return { homeCurrency, originalCurrency, kept };
}

function withoutPayPal({ payPal: _theirs, ...person }: Person): Person {
  return person;
}

/** Whoever was paid and says so needs no second step. Someone without an account cannot be asked. */
function receivedAtFirst(state: AppState, { toId }: Settlement, actorPersonId: string): boolean | undefined {
  if (toId === actorPersonId) return true;
  return state.people.find((person) => person.id === toId)?.claimed ? false : undefined;
}

function validateSettlementReferences(state: AppState, fromId: string, toId: string, groupId: string | null): void {
  const people = new Set(state.people.map((person) => person.id));
  if (fromId === toId || !people.has(fromId) || !people.has(toId)) throw new Error("Settlement participants are invalid.");
  if (groupId) {
    const group = state.groups.find((item) => item.id === groupId);
    if (!group || !group.memberIds.includes(fromId) || !group.memberIds.includes(toId)) throw new Error("Settlement participants do not belong to the group.");
    if (group.status === "closed") throw new Error("This group is closed and read-only.");
  }
}

function validateGroupReferences(state: AppState, group: Group): void {
  const people = new Set(state.people.map((person) => person.id));
  if (!group.name.trim() || group.memberIds.length < 2 || new Set(group.memberIds).size !== group.memberIds.length || group.memberIds.some((id) => !people.has(id))) {
    throw new Error("Group members or name are invalid.");
  }
  if (group.type === "trip" && group.startDate && group.endDate && group.endDate < group.startDate) {
    throw new Error("Trip end date cannot be before its start date.");
  }
}

export const MAX_TRIP_ITEMS = 300;

const isMember = (state: AppState, groupId: string, personId: string) =>
  state.groups.some((group) => group.id === groupId && group.memberIds.includes(personId));

function tripItemProblem(state: AppState, item: TripItem): string | null {
  if (!state.groups.some((group) => group.id === item.groupId)) return "Group was not found.";
  if (!item.title.trim()) return "Give it a name.";
  if ((item.lat == null) !== (item.lng == null)) return "The map position is incomplete.";
  if (item.date && item.endDate && item.endDate <= item.date) return "Check-out must be after check-in.";
  if (item.kind === "cash" && item.priceMinor == null) return "Enter how much was taken out.";
  if (item.priceMinor != null && !(Number.isSafeInteger(item.priceMinor) && item.priceMinor > 0)) return "Enter a valid price greater than zero.";
  return null;
}

/** Only known fields are stored, and each kind keeps only its own. */
function tripItemFields(item: TripItem) {
  const { id, groupId, kind, url, category, lat, lng, date, endDate } = item;
  const stay = kind === "stay";
  const fields = {
    id, groupId, kind, url, date, lat, lng,
    title: item.title.trim(),
    address: item.address?.trim() || undefined,
    notes: item.notes?.trim() || undefined,
    category: kind === "place" ? category : undefined,
    endDate: stay ? endDate : undefined,
    priceMinor: item.priceMinor,
    currency: item.priceMinor == null ? undefined : normalizedCurrency(item.currency ?? undefined),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null)) as typeof fields;
}

function eventFor(
  mutation: FinancialMutation,
  actorPersonId: string,
  now: number,
): FinancialActivityEvent | null {
  switch (mutation.type) {
    case "addExpense":
      return { id: `activity:${mutation.expense.id}:created`, kind: "expense-created", actorPersonId, groupId: mutation.expense.groupId, entityId: mutation.expense.id, summary: `Added ${mutation.expense.description}`, createdAt: now };
    case "updateExpense":
    case "updateLinkedExpense":
      return { id: `activity:${mutation.expense.id}:updated:${now}`, kind: "expense-updated", actorPersonId, groupId: mutation.expense.groupId, entityId: mutation.expense.id, summary: `Updated ${mutation.expense.description}`, createdAt: now };
    case "deleteExpense":
      return { id: `activity:${mutation.expenseId}:deleted:${now}`, kind: "expense-deleted", actorPersonId, groupId: null, entityId: mutation.expenseId, summary: "Removed an expense", createdAt: now };
    case "addSettlement":
      return { id: `activity:${mutation.settlement.id}:created`, kind: "settlement-created", actorPersonId, groupId: mutation.settlement.groupId, entityId: mutation.settlement.id, summary: "Recorded a settlement", createdAt: now };
    case "deleteSettlement":
      return { id: `activity:${mutation.settlementId}:deleted:${now}`, kind: "settlement-deleted", actorPersonId, groupId: null, entityId: mutation.settlementId, summary: "Removed a settlement", createdAt: now };
    case "addGroup":
      return { id: `activity:${mutation.group.id}:created`, kind: "group-created", actorPersonId, groupId: mutation.group.id, entityId: mutation.group.id, summary: `Created ${mutation.group.name}`, createdAt: now };
    case "updateGroup": {
      const kind = mutation.group.status === "closed" ? "group-closed" : mutation.group.closedAt == null ? "group-reopened" : "group-updated";
      return { id: `activity:${mutation.group.id}:updated:${now}`, kind, actorPersonId, groupId: mutation.group.id, entityId: mutation.group.id, summary: `Updated ${mutation.group.name}`, createdAt: now };
    }
    case "setTripStatus":
      return { id: `activity:${mutation.groupId}:status:${now}`, kind: mutation.status === "closed" ? "group-closed" : "group-reopened", actorPersonId, groupId: mutation.groupId, entityId: mutation.groupId, summary: mutation.status === "closed" ? "Closed the trip" : "Reopened the trip", createdAt: now };
    case "deleteGroup":
    case "addPerson":
    case "attachReceipt":
    case "updateReconciliation":
    case "addTripItems":
    case "updateTripItem":
    case "deleteTripItem":
    case "setTripMarks":
    case "confirmSettlement":
    case "setPayPal":
    case "pickItems":
      return null;
  }
}

function appendActivity(state: AppState, event: FinancialActivityEvent | null): AppState {
  if (!event) return state;
  const existing = state.financialActivity ?? [];
  return { ...state, financialActivity: [...existing, event].slice(-ACTIVITY_LIMIT) };
}

export function applyFinancialMutation(
  state: AppState,
  mutation: FinancialMutation,
  actorPersonId: string,
  now = Date.now(),
  changeId?: string,
): AppState {
  let next: AppState;
  switch (mutation.type) {
    case "addPerson":
      if (state.people.some((person) => person.id === mutation.person.id)) return state;
      next = { ...state, people: [...state.people, withoutPayPal(mutation.person)] };
      break;
    case "addGroup":
      if (state.groups.some((group) => group.id === mutation.group.id)) return state;
      validateGroupReferences(state, mutation.group);
      next = { ...state, groups: [...state.groups, stamped({ ...mutation.group, homeCurrency: normalizedCurrency(mutation.group.homeCurrency ?? state.defaultCurrency), createdBy: actorPersonId }, changeId)] };
      break;
    case "updateGroup": {
      const previous = state.groups.find((group) => group.id === mutation.group.id);
      if (!previous) throw new Error("Group was not found.");
      validateGroupReferences(state, mutation.group);
      const removedMemberIds = new Set(previous.memberIds.filter((personId) => !mutation.group.memberIds.includes(personId)));
      const removedMemberHasHistory = state.expenses.some((expense) =>
        expense.groupId === previous.id && expense.splits.some((split) => removedMemberIds.has(split.personId)),
      ) || state.settlements.some((settlement) =>
        settlement.groupId === previous.id && (removedMemberIds.has(settlement.fromId) || removedMemberIds.has(settlement.toId)),
      );
      if (removedMemberHasHistory) throw new Error("Members with expense or payment history cannot be removed from the group.");
      const hasFinancialHistory = state.expenses.some((expense) => expense.groupId === previous.id) || state.settlements.some((settlement) => settlement.groupId === previous.id);
      const group = stamped({ ...mutation.group, homeCurrency: normalizedCurrency(mutation.group.homeCurrency ?? previous.homeCurrency ?? state.defaultCurrency), dailyBudget: mutation.group.dailyBudget ?? previous.dailyBudget, createdAt: previous.createdAt, createdBy: previous.createdBy }, changeId, previous);
      if (hasFinancialHistory && group.homeCurrency !== normalizedCurrency(previous.homeCurrency ?? state.defaultCurrency)) throw new Error("A group's home currency locks after its first expense or settlement.");
      next = { ...state, groups: state.groups.map((item) => item.id === group.id ? group : item) };
      break;
    }
    case "deleteGroup": {
      const expenseIds = new Set(state.expenses.filter((expense) => expense.groupId === mutation.groupId).map((expense) => expense.id));
      const reconciliation = [...expenseIds].reduce(
        (current, expenseId) => removeExpenseFromReconciliation(current, expenseId),
        state.reconciliation,
      );
      next = {
        ...state,
        groups: state.groups.filter((group) => group.id !== mutation.groupId),
        expenses: state.expenses.filter((expense) => expense.groupId !== mutation.groupId),
        settlements: state.settlements.filter((settlement) => settlement.groupId !== mutation.groupId),
        ...(state.tripItems && { tripItems: state.tripItems.filter((item) => item.groupId !== mutation.groupId) }),
        reconciliation,
      };
      break;
    }
    case "addExpense": {
      if (!isBalancedExpense(mutation.expense)) throw new Error("Expense splits must balance exactly.");
      validateExpenseReferences(state, mutation.expense);
      if (state.expenses.some((expense) => expense.id === mutation.expense.id)) return state;
      const groupCurrency = mutation.expense.groupId ? state.groups.find((group) => group.id === mutation.expense.groupId)?.homeCurrency : state.defaultCurrency;
      const homeCurrency = normalizedCurrency(mutation.expense.homeCurrency ?? groupCurrency);
      const originalCurrency = normalizedCurrency(mutation.expense.originalCurrency ?? homeCurrency);
      validateOriginalSplits(mutation.expense, homeCurrency, originalCurrency, mutation.expense.originalAmountMinor ?? mutation.expense.amount);
      const expense = stamped(withPickedShares({ ...mutation.expense, homeCurrency, originalCurrency, originalAmountMinor: mutation.expense.originalAmountMinor ?? mutation.expense.amount, fx: mutation.expense.fx ?? identityFx(originalCurrency, mutation.expense.date), createdBy: actorPersonId, updatedBy: actorPersonId, updatedAt: now }), changeId);
      next = {
        ...state,
        expenses: [...state.expenses, expense],
        reconciliation: syncExpenseToReconciliation(state.reconciliation, expense, [...state.expenses, expense]),
      };
      break;
    }
    case "updateExpense": {
      if (!isBalancedExpense(mutation.expense)) throw new Error("Expense splits must balance exactly.");
      validateExpenseReferences(state, mutation.expense);
      const previous = state.expenses.find((expense) => expense.id === mutation.expense.id);
      if (!previous) throw new Error("Expense not found.");
      const { homeCurrency, originalCurrency, kept } = resolveCurrencies(state, mutation.expense, previous);
      // Back in the home currency, no earlier rate or original amount may linger.
      const identity = originalCurrency === homeCurrency;
      const originalAmountMinor = identity ? mutation.expense.amount : mutation.expense.originalAmountMinor ?? kept?.originalAmountMinor ?? mutation.expense.amount;
      const fx = identity
        ? mutation.expense.fx?.source === "identity" ? mutation.expense.fx : identityFx(originalCurrency, mutation.expense.date)
        : mutation.expense.fx ?? kept?.fx ?? identityFx(originalCurrency, mutation.expense.date);
      validateOriginalSplits(mutation.expense, homeCurrency, originalCurrency, originalAmountMinor, previous);
      const expense = withPickedShares({ ...mutation.expense, picks: picksAfterEdit(mutation.expense, previous), homeCurrency, originalCurrency, originalAmountMinor, fx, receipt: receiptAfterEdit(mutation, previous.receipt), createdAt: previous.createdAt, createdBy: previous.createdBy, updatedBy: actorPersonId, updatedAt: now });
      const saved = stamped(expense, changeId, previous);
      next = {
        ...state,
        expenses: state.expenses.map((item) => item.id === saved.id ? saved : item),
        reconciliation: syncExpenseToReconciliation(state.reconciliation, saved, state.expenses),
      };
      break;
    }
    case "updateLinkedExpense": {
      if (!isBalancedExpense(mutation.expense)) throw new Error("Expense splits must balance exactly.");
      validateExpenseReferences(state, mutation.expense);
      const previous = state.expenses.find((expense) => expense.id === mutation.expense.id);
      if (!previous) throw new Error("Expense not found.");
      const { homeCurrency, originalCurrency, kept } = resolveCurrencies(state, mutation.expense, previous);
      validateOriginalSplits(mutation.expense, homeCurrency, originalCurrency, mutation.expense.originalAmountMinor ?? kept?.originalAmountMinor ?? mutation.expense.amount, previous);
      const expense = stamped({ ...withPickedShares({ ...mutation.expense, picks: picksAfterEdit(mutation.expense, previous) }), receipt: receiptAfterEdit(mutation, previous.receipt), createdAt: previous.createdAt, createdBy: previous.createdBy, updatedBy: actorPersonId, updatedAt: now }, changeId, previous);
      next = {
        ...state,
        expenses: state.expenses.map((item) => item.id === expense.id ? expense : item),
        reconciliation: mutation.reconciliation,
      };
      break;
    }
    case "pickItems": {
      const previous = state.expenses.find((expense) => expense.id === mutation.expenseId);
      if (!previous) throw new Error("Expense not found.");
      if (!previous.picks) throw new Error("This cost is split another way now.");
      if (!previous.splits.some((split) => split.personId === actorPersonId)) throw new Error("Only people who share this cost can pick items.");
      const wanted = new Map(mutation.picks.map(({ id, on }) => [id, on]));
      // The change id stays: picking never clashes with an edit, which keeps the picks it finds.
      const saved = withPickedShares({ ...previous, picks: previous.picks.map((pick) => {
        const on = wanted.get(pick.id);
        if (on === undefined || pick.by.includes(actorPersonId) === on) return pick;
        return { ...pick, by: on ? [...pick.by, actorPersonId] : pick.by.filter((id) => id !== actorPersonId) };
      }) });
      const expenses = state.expenses.map((item) => item === previous ? saved : item);
      next = { ...state, expenses, reconciliation: syncExpenseToReconciliation(state.reconciliation, saved, expenses) };
      break;
    }
    case "attachReceipt": {
      const previous = state.expenses.find((expense) => expense.id === mutation.expenseId);
      if (!previous) throw new Error("Expense not found.");
      if (previous.receipt?.id === mutation.receipt.id) return state;
      if (previous.receipt && previous.receipt.id !== mutation.replaces) throw new Error("Someone else added a photo to this cost.");
      next = { ...state, expenses: state.expenses.map((item) => item === previous ? { ...item, receipt: mutation.receipt } : item) };
      // Adding a photo to your own cost is part of adding the cost.
      return previous.receipt || previous.createdBy !== actorPersonId
        ? appendActivity(next, { id: `activity:${previous.id}:receipt:${mutation.receipt.id}`, kind: "expense-updated", actorPersonId, groupId: previous.groupId, entityId: previous.id, summary: `${previous.receipt ? "Replaced" : "Added"} the receipt photo for ${previous.description}`, createdAt: now })
        : next;
    }
    case "deleteExpense":
      next = {
        ...state,
        expenses: state.expenses.filter((expense) => expense.id !== mutation.expenseId),
        reconciliation: removeExpenseFromReconciliation(state.reconciliation, mutation.expenseId),
      };
      break;
    case "addSettlement": {
      if (state.settlements.some((settlement) => settlement.id === mutation.settlement.id)) return state;
      if (!Number.isInteger(mutation.settlement.amount) || mutation.settlement.amount <= 0) throw new Error("Settlement amount must be a positive number of cents.");
      if (!isValidCalendarDate(mutation.settlement.date)) throw new Error("Enter a valid payment date.");
      validateSettlementReferences(state, mutation.settlement.fromId, mutation.settlement.toId, mutation.settlement.groupId);
      const group = state.groups.find((item) => item.id === mutation.settlement.groupId);
      const homeCurrency = normalizedCurrency(group?.homeCurrency ?? state.defaultCurrency);
      const currency = normalizedCurrency(mutation.settlement.currency ?? homeCurrency);
      if (group && currency !== homeCurrency) throw new Error("Payment currency must match the group's home currency.");
      next = { ...state, settlements: [...state.settlements, stamped({ ...mutation.settlement, currency, received: receivedAtFirst(state, mutation.settlement, actorPersonId), createdBy: actorPersonId, updatedBy: actorPersonId, updatedAt: now }, changeId)] };
      break;
    }
    case "confirmSettlement": {
      const settlement = state.settlements.find((item) => item.id === mutation.settlementId);
      if (!settlement) throw new Error("This payment was removed.");
      if (settlement.toId !== actorPersonId) throw new Error("Only the person who was paid can confirm it.");
      if (settlement.received) return state;
      next = { ...state, settlements: state.settlements.map((item) => item === settlement ? { ...item, received: true } : item) };
      break;
    }
    case "setPayPal":
      if (mutation.name !== undefined && !isPayPalName(mutation.name)) throw new Error("That is not a PayPal.Me name.");
      next = { ...state, people: state.people.map((person) => person.id === actorPersonId ? { ...withoutPayPal(person), ...(mutation.name && { payPal: mutation.name }) } : person) };
      break;
    case "deleteSettlement":
      next = { ...state, settlements: state.settlements.filter((settlement) => settlement.id !== mutation.settlementId) };
      break;
    case "setTripStatus": {
      const group = state.groups.find((item) => item.id === mutation.groupId);
      if (!group) throw new Error("Group was not found.");
      if (group.type === "trip" && mutation.status === "closed") {
        const ledger = buildLedger(state, { groupId: group.id });
        const unsettled = (group.simplifyDebts ? simplifyDebts(ledger) : rawDebts(ledger)).length > 0;
        if (unsettled) throw new Error("Record or settle all repayments before closing this trip.");
      }
      const workspace = state.reconciliation.workspace;
      const tripId = tripIdForGroup(group.id);
      const period = workspace?.periods.find((item) => item.tripId === tripId);
      if (group.type === "trip" && mutation.status === "closed" && period?.status === "open") {
        const pending = workspace?.transactions.some((item) => item.tripId === tripId && !["reconciled", "excluded"].includes(item.status));
        if (pending && !mutation.allowUnreconciled) throw new Error("Resolve reconciliation or explicitly skip it before closing this trip.");
      }
      const nextWorkspace = workspace ? {
        ...workspace,
        periods: period ? workspace.periods.map((item) => item.tripId === tripId ? { ...item, status: mutation.status, closedAt: mutation.status === "closed" ? new Date(now).toISOString() : item.closedAt, reopenedAt: mutation.status === "open" ? new Date(now).toISOString() : item.reopenedAt } : item) : workspace.periods,
      } : undefined;
      next = {
        ...state,
        groups: state.groups.map((item) => item.id === group.id ? stamped({ ...item, status: mutation.status, closedAt: mutation.status === "closed" ? now : undefined }, changeId, item) : item),
        reconciliation: nextWorkspace ? { ...state.reconciliation, workspace: nextWorkspace } : state.reconciliation,
      };
      break;
    }
    case "updateReconciliation":
      next = { ...state, reconciliation: mutation.reconciliation };
      break;
    case "addTripItems": {
      const existing = state.tripItems ?? [];
      const known = new Set(existing.map((item) => item.id));
      const added: TripItem[] = [];
      for (const item of mutation.items) {
        if (known.has(item.id)) continue;
        const problem = tripItemProblem(state, item);
        if (problem) throw new Error(problem);
        known.add(item.id);
        // Adding a place counts as wanting to go. Nobody can vote for someone else.
        added.push(stamped<TripItem>({ ...tripItemFields(item), votes: item.kind === "place" && isMember(state, item.groupId, actorPersonId) ? [actorPersonId] : [], doneBy: [], createdBy: actorPersonId, createdAt: now }, changeId));
      }
      if (!added.length) return state;
      const tripItems = [...existing, ...added];
      for (const groupId of new Set(added.map((item) => item.groupId))) {
        if (tripItems.filter((item) => item.groupId === groupId).length > MAX_TRIP_ITEMS) throw new Error(`A group can keep ${MAX_TRIP_ITEMS} places and tasks. Remove some first.`);
      }
      next = { ...state, tripItems };
      break;
    }
    case "updateTripItem": {
      const previous = state.tripItems?.find((item) => item.id === mutation.item.id);
      if (!previous) throw new Error("This was removed.");
      if (previous.kind === "cash") throw new Error("Remove this cash and add it again.");
      const submitted = { ...mutation.item, groupId: previous.groupId, kind: previous.kind };
      const problem = tripItemProblem(state, submitted);
      if (problem) throw new Error(problem);
      const { votes, doneBy, createdBy, createdAt } = previous;
      const saved = stamped<TripItem>({ ...tripItemFields(submitted), votes, doneBy, createdBy, createdAt, updatedBy: actorPersonId, updatedAt: now }, changeId, previous);
      next = { ...state, tripItems: state.tripItems!.map((item) => item === previous ? saved : item) };
      break;
    }
    case "deleteTripItem":
      if (state.tripItems?.some((item) => item.id === mutation.itemId && item.kind === "cash" && item.createdBy !== actorPersonId)) throw new Error("Only the person who took out this cash can remove it.");
      next = { ...state, tripItems: state.tripItems?.filter((item) => item.id !== mutation.itemId) };
      break;
    case "setTripMarks": {
      if (!isMember(state, mutation.groupId, actorPersonId)) throw new Error("Only people in this group can do that.");
      const wanted = new Map(mutation.marks.map(({ itemId, mark, on }) => [`${mark}:${itemId}`, on]));
      const marked = (people: string[], on: boolean | undefined) => on === undefined || people.includes(actorPersonId) === on
        ? people
        : on ? [...people, actorPersonId] : people.filter((id) => id !== actorPersonId);
      next = {
        ...state,
        tripItems: state.tripItems?.map((item) => {
          if (item.groupId !== mutation.groupId) return item;
          const votes = marked(item.votes, wanted.get(`vote:${item.id}`));
          const doneBy = marked(item.doneBy, wanted.get(`done:${item.id}`));
          return votes === item.votes && doneBy === item.doneBy ? item : { ...item, votes, doneBy };
        }),
      };
      break;
    }
    default: {
      const unknown: never = mutation;
      throw new Error(`Unknown change type: ${(unknown as { type?: unknown }).type}.`);
    }
  }
  return appendActivity(next, eventFor(mutation, actorPersonId, now));
}
