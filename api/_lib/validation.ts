import type { FinancialMutation } from "../../src/types.js";
import { isValidCalendarDate } from "../../src/utils/dates.js";
import { isFiscalLink } from "../../src/fiscalReceipt.js";
import { MAX_PICKS } from "../../src/picks.js";
import { isPayPalName } from "../../src/utils/payPal.js";
import { isWebLink } from "../../src/utils/webLink.js";
import { HttpError } from "./http.js";

/* Shape checks for what a browser sends. Money rules live in src/domain.ts and
 * permissions in authorization.ts. Limits are generous so existing records can
 * always be saved again. */

type Fields = Record<string, unknown>;

function check(ok: boolean, field: string): void {
  if (!ok) throw new HttpError(400, `Financial mutation is invalid: ${field}.`, "invalid");
}

function object(value: unknown, field: string): Fields {
  check(Boolean(value) && typeof value === "object" && !Array.isArray(value), field);
  return value as Fields;
}

const isText = (value: unknown, max: number) => typeof value === "string" && value.length <= max;
const text = (value: unknown, field: string, max = 200) => check(isText(value, max), field);
const required = (value: unknown, field: string, max = 200) => check(isText(value, max) && (value as string).trim().length > 0, field);
const number = (value: unknown, field: string) => check(Number.isFinite(value), field);
const date = (value: unknown, field: string) => check(typeof value === "string" && isValidCalendarDate(value), field);
const optional = (value: unknown, field: string, test: (value: unknown, field: string) => void) => {
  if (value != null) test(value, field);
};

function list(value: unknown, field: string, max = 500): unknown[] {
  check(Array.isArray(value) && value.length <= max, field);
  return value as unknown[];
}

function person(value: unknown): void {
  const item = object(value, "person");
  required(item.id, "person id");
  required(item.name, "name");
  text(item.color, "color", 64);
  optional(item.email, "email", (v, f) => text(v, f, 320));
  optional(item.avatarUrl, "avatar", (v, f) => text(v, f, 2_000));
}

function group(value: unknown): void {
  const item = object(value, "group");
  required(item.id, "group id");
  required(item.name, "name");
  check(["trip", "home", "couple", "other"].includes(item.type as string), "group type");
  list(item.memberIds, "members").forEach((id) => required(id, "member"));
  number(item.createdAt, "created time");
  check(typeof item.simplifyDebts === "boolean", "simplify debts");
  check(item.status == null || item.status === "open" || item.status === "closed", "status");
  for (const key of ["startDate", "endDate"]) if (item[key]) date(item[key], key);
  optional(item.homeCurrency, "currency", (v, f) => text(v, f, 8));
  optional(item.icon, "icon", (v, f) => text(v, f, 64));
  optional(item.dailyBudget, "daily budget", (value) => {
    const budget = object(value, "daily budget");
    check(typeof budget.currency === "string" && /^[A-Z]{3}$/.test(budget.currency), "currency");
    list(budget.amounts, "daily budget", 12).forEach((entry) => {
      const part = object(entry, "daily budget");
      required(part.category, "category");
      check(Number.isSafeInteger(part.amountMinor) && (part.amountMinor as number) >= 0 && (part.amountMinor as number) <= 100_000_000, "amount");
    });
  });
}

function allocations(value: unknown): void {
  list(value, "allocations").forEach((entry) => {
    const item = object(entry, "allocation");
    required(item.personId, "allocation person");
    number(item.amountMinor, "allocation amount");
  });
}

function receiptAllocation(value: unknown): void {
  const item = object(value, "receipt allocation");
  text(item.currency, "currency", 8);
  number(item.totalMinor, "receipt total");
  for (const key of ["items", "charges"]) {
    list(item[key], key).forEach((entry) => {
      const line = object(entry, key);
      text(key === "items" ? line.description : line.label, "receipt line", 500);
      number(line.amountMinor, "receipt line amount");
      allocations(line.allocations);
    });
  }
  allocations(item.participantTotalsMinor);
}

function receipt(value: unknown): void {
  const item = object(value, "receipt");
  check(typeof item.id === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(item.id), "receipt id");
  required(item.storagePath, "receipt path", 400);
  text(item.fileName, "file name", 500);
  number(item.width, "receipt width");
  number(item.height, "receipt height");
  optional(item.merchant, "merchant", (v, f) => text(v, f, 500));
  optional(item.totalCents, "receipt total", number);
  optional(item.receiptDate, "receipt date", (v, f) => text(v, f, 40));
}

function expense(value: unknown): void {
  const item = object(value, "expense");
  required(item.id, "expense id");
  required(item.description, "description", 1_000);
  number(item.amount, "amount");
  text(item.category, "category", 64);
  date(item.date, "date");
  check(item.groupId === null || isText(item.groupId, 200), "group");
  text(item.splitMethod, "split method", 32);
  list(item.splits, "splits").forEach((entry) => {
    const split = object(entry, "split");
    required(split.personId, "participant");
    number(split.owes, "share");
    number(split.paid, "payment");
    optional(split.owesOriginal, "original share", number);
    optional(split.paidOriginal, "original payment", number);
  });
  number(item.createdAt, "created time");
  optional(item.notes, "notes", (v, f) => text(v, f, 10_000));
  optional(item.homeCurrency, "currency", (v, f) => text(v, f, 8));
  optional(item.originalCurrency, "currency", (v, f) => text(v, f, 8));
  optional(item.originalAmountMinor, "original amount", number);
  optional(item.fx, "exchange rate", (v, f) => {
    const fx = object(v, f);
    text(fx.rate, f, 64);
    text(fx.rateDate, f, 40);
    optional(fx.source, f, (source, name) => check(["identity", "frankfurter", "manual", "card"].includes(source as string), name));
  });
  optional(item.receipt, "receipt", receipt);
  optional(item.receiptAllocation, "receipt allocation", receiptAllocation);
  optional(item.tripItemId, "place", required);
  optional(item.paidWith, "way of paying", (v, f) => check(["card", "pix", "cash", "pot"].includes(v as string), f));
  optional(item.fiscalUrl, "receipt link", (v, f) => check(isFiscalLink(v), f));
  optional(item.picks, "items", (value) => list(value, "items", MAX_PICKS).forEach((entry) => {
    const pick = object(entry, "item");
    required(pick.id, "item id");
    required(pick.label, "item name", 120);
    check(Number.isSafeInteger(pick.minor) && (pick.minor as number) > 0 && (pick.minor as number) <= 100_000_000, "item amount");
    list(pick.by, "item people", 200).forEach((id) => required(id, "item person"));
  }));
}

function tripItem(value: unknown): void {
  const item = object(value, "place");
  required(item.id, "place id");
  required(item.groupId, "group");
  check(["stay", "place", "task", "cash"].includes(item.kind as string), "kind of place");
  required(item.title, "name");
  // Opened when tapped, so nothing but a web address may be saved.
  optional(item.url, "link", (v, f) => check(isWebLink(v), f));
  optional(item.category, "category", (v, f) => text(v, f, 64));
  optional(item.address, "address", (v, f) => text(v, f, 300));
  optional(item.notes, "notes", (v, f) => text(v, f, 2_000));
  optional(item.lat, "map position", (v, f) => check(Number.isFinite(v) && Math.abs(v as number) <= 90, f));
  optional(item.lng, "map position", (v, f) => check(Number.isFinite(v) && Math.abs(v as number) <= 180, f));
  for (const key of ["date", "endDate"]) optional(item[key], key, date);
  optional(item.priceMinor, "price", number);
  optional(item.currency, "currency", (v, f) => check(typeof v === "string" && /^[A-Z]{3}$/.test(v), f));
}

function settlement(value: unknown): void {
  const item = object(value, "payment");
  required(item.id, "payment id");
  required(item.fromId, "payer");
  required(item.toId, "recipient");
  number(item.amount, "amount");
  date(item.date, "date");
  check(item.groupId === null || isText(item.groupId, 200), "group");
  number(item.createdAt, "created time");
  optional(item.currency, "currency", (v, f) => text(v, f, 8));
}

/** Rejects unknown change types: applying one would leave no ledger to save. */
export function validateMutation(value: FinancialMutation): void {
  const mutation = object(value, "change");
  switch (mutation.type) {
    case "addPerson": return person(mutation.person);
    case "addGroup":
    case "updateGroup": return group(mutation.group);
    case "deleteGroup": return required(mutation.groupId, "group id");
    case "addExpense": return expense(mutation.expense);
    case "updateExpense":
      expense(mutation.expense);
      return optional(mutation.removedReceiptId, "removed receipt", required);
    case "attachReceipt":
      required(mutation.expenseId, "expense id");
      receipt(mutation.receipt);
      return optional(mutation.replaces, "replaced receipt", required);
    case "pickItems":
      required(mutation.expenseId, "expense id");
      return list(mutation.picks, "items", MAX_PICKS).forEach((value) => {
        const pick = object(value, "item");
        required(pick.id, "item id");
        check(typeof pick.on === "boolean", "item");
      });
    case "updateLinkedExpense":
      expense(mutation.expense);
      object(mutation.reconciliation, "reconciliation");
      return;
    case "deleteExpense": return required(mutation.expenseId, "expense id");
    case "addSettlement": return settlement(mutation.settlement);
    case "deleteSettlement": return required(mutation.settlementId, "payment id");
    case "confirmSettlement": return required(mutation.settlementId, "payment id");
    case "setPayPal": return optional(mutation.name, "PayPal.Me name", (v, f) => check(isPayPalName(v), f));
    case "setTripStatus":
      required(mutation.groupId, "group id");
      return check(mutation.status === "open" || mutation.status === "closed", "status");
    case "updateReconciliation":
      object(mutation.reconciliation, "reconciliation");
      return;
    case "addTripItems": {
      const items = list(mutation.items, "places", 50);
      check(items.length > 0, "places");
      return items.forEach(tripItem);
    }
    case "updateTripItem": return tripItem(mutation.item);
    case "deleteTripItem": return required(mutation.itemId, "place id");
    case "setTripMarks":
      required(mutation.groupId, "group id");
      return list(mutation.marks, "votes", 600).forEach((value) => {
        const mark = object(value, "vote");
        required(mark.itemId, "place id");
        check(mark.mark === "vote" || mark.mark === "done", "vote");
        check(typeof mark.on === "boolean", "vote");
      });
    default: check(false, "unknown change");
  }
}
