import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { cashPots } from "../cashPot";
import { MAX_PICKS, sharesFromPicks } from "../picks";
import type { Expense, ExpenseSplit, FxSnapshot, PaidWith, ReceiptAttachment, ReceiptPick, SplitMethod } from "../types";
import { useAppShell } from "../appShell";
import { POSTCARD } from "../design/look";
import { askGoogle, mayAskGoogle } from "../assist";
import { saveReader } from "../receiptReader";
import { uid, useStore, type NewPhoto } from "../store";
import { centsToInput, exactMoney as formatMoney, parseMoney, percentageInputsFromAmounts, splitByWeights, splitEqually } from "../utils/money";
import { CATEGORIES, CATEGORY_META, guessCategory, normalizeExpenseCategory, type SelectableExpenseCategory } from "../utils/categories";
import {
  cardRate, convertMinor, currencyLabel, currencyPrefix, ENTRY_CURRENCIES, expenseCurrency, formatRate, groupCurrency,
  hasOriginalSplits, identityFx, isForeign, normalizedCurrency, parseRate, rateSource, shareProportionally, splitsFromOriginals,
} from "../utils/currency";
import { useRate } from "../fx";
import { CategoryIcon } from "./Icons";
import { monthDay, today, yesterday } from "../utils/dates";
import { readQuickLine } from "../utils/quickLine";
import { hasLink } from "../utils/sharedLink";
import { tripLink } from "../tripViews";
import { keepUnfinishedLine, likelyGroupId, unfinishedLine } from "../quickAdd";
import { Modal } from "./Modal";
import { Avatar } from "./Avatar";
import { DatePicker } from "./DatePicker";
import { QuickAdd } from "./QuickAdd";
import type { ParsedReceipt } from "../receiptOcr";

const METHOD_LABELS: { id: SplitMethod; label: string }[] = [
  { id: "equally", label: "Equally" },
  { id: "exact", label: "Exact amounts" },
  { id: "percentage", label: "Percentages" },
  { id: "shares", label: "Shares" },
];

/** A typed percentage, "33,3" or "33.3"; NaN when it is not a plain number. */
function parsePercent(input: string): number {
  return /^\s*\d*([.,]\d*)?\s*$/.test(input) ? Number(input.replace(",", ".")) : NaN;
}

export interface AddExpenseModalProps {
  onClose: () => void;
  /** preselect a group */
  groupId?: string | null;
  /** preselect a friend for a non-group expense */
  friendId?: string;
  /** when set, edit this expense instead of creating one */
  expense?: Expense;
  /** a new cost made from a stay or place, with what is already known about it */
  start?: ExpenseStart;
}

export interface ExpenseStart {
  tripItemId: string;
  description: string;
  category: SelectableExpenseCategory;
  amountMinor?: number;
  currency?: string;
}

/** null when the result is too large to hold as cents. */
function toHome(amount: number, fx: FxSnapshot): number | null {
  try {
    return convertMinor(amount, fx);
  } catch {
    return null;
  }
}

export function AddExpenseModal({ onClose, groupId, friendId, expense, start }: AddExpenseModalProps) {
  const { state, saveExpense, peopleById, currentPersonId, getToken, session, photos } = useStore();
  const { opensOffline } = useAppShell();
  const navigate = useNavigate();
  const fieldId = useId();
  const expenseId = useRef(expense?.id ?? "");
  const saveInProgress = useRef(false);
  const newestPhoto = useRef("");
  // A photo already chosen for this cost that has not been sent yet.
  const waitingPhoto = photos.waiting.find((photo) => photo.expenseId === expense?.id);
  // Settled once: a refresh while the form is open must not move the cost or change its split.
  const [initialGroupId] = useState(() => expense ? expense.groupId ?? "" : groupId ?? (friendId ? "" : likelyGroupId(state, currentPersonId)));
  const [splitTemplate] = useState(() => expense ?? [...state.expenses]
    .filter((item) => item.groupId === (initialGroupId || null))
    .sort((a, b) => b.createdAt - a.createdAt)
    .find((item) => item.splitMethod === "equally" || item.splitMethod === "percentage" || item.splitMethod === "shares"));

  // Set when this cost was entered abroad with its shares; its form then speaks that currency.
  const originals = expense && isForeign(expense) && hasOriginalSplits(expense) ? expense : undefined;
  const expenseHome = expense && expenseCurrency(state, expense);

  const [description, setDescription] = useState(expense?.description ?? start?.description ?? "");
  const [amountText, setAmountText] = useState(expense ? centsToInput(originals?.originalAmountMinor ?? expense.amount) : start?.amountMinor ? centsToInput(start.amountMinor) : "");
  const [chosenCurrency, setChosenCurrency] = useState<string | null>(start?.amountMinor ? start.currency ?? null : null);
  // null until the person picks a way to set the rate themselves.
  const [chosenRateMode, setRateMode] = useState<"auto" | "card" | "manual" | null>(null);
  const [cardText, setCardText] = useState<string | null>(null);
  const [rateText, setRateText] = useState("");
  const [service, setService] = useState(false);
  const [couvertText, setCouvertText] = useState("");
  const [paidWith, setPaidWith] = useState<PaidWith | undefined>(expense?.paidWith);
  const [fiscalUrl, setFiscalUrl] = useState(expense?.fiscalUrl);
  const [category, setCategory] = useState<SelectableExpenseCategory>(
    () => start?.category ?? normalizeExpenseCategory(expense?.category ?? "other", expense?.description),
  );
  const [categoryTouched, setCategoryTouched] = useState(Boolean(expense || start));
  const [date, setDate] = useState(expense?.date ?? today());
  const [notes, setNotes] = useState(expense?.notes ?? "");
  const [selectedGroupId, setSelectedGroupId] = useState<string>(
    initialGroupId,
  );
  const [payerId, setPayerId] = useState<string>(
    () => {
      const payers = expense?.splits.filter((split) => split.paid > 0) ?? [];
      return payers.length > 1 ? "" : payers[0]?.personId ?? defaultPayer(initialGroupId);
    },
  );
  const [paidAmounts, setPaidAmounts] = useState(() => Object.fromEntries(
    expense?.splits.map((split) => {
      const paid = originals ? split.paidOriginal : split.paid;
      return [split.personId, paid ? centsToInput(paid) : ""];
    }) ?? [],
  ));
  const [method, setMethod] = useState<SplitMethod>(expense?.splitMethod === "adjustment" ? "exact" : expense?.splitMethod ?? startingMethod(defaultPeople(initialGroupId), initialGroupId));
  const [splitEdited, setSplitEdited] = useState(false);
  const [picking, setPicking] = useState(Boolean(expense?.picks));
  const [participants, setParticipants] = useState<Set<string>>(() => {
    if (expense) return new Set(expense.splits.map((s) => s.personId));
    return defaultPeople(initialGroupId);
  });
  // per-person raw inputs for exact / percentage / shares
  const [exact, setExact] = useState<Record<string, string>>(() => initFromExpense("exact"));
  const [percent, setPercent] = useState<Record<string, string>>(() => initFromExpense("percentage"));
  const [shares, setShares] = useState<Record<string, string>>(() => initFromExpense("shares"));
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [scanProgress, setScanProgress] = useState(0);
  const [preparedReceipt, setPreparedReceipt] = useState<{ blob: Blob; width: number; height: number; fileName: string; id: string } | null>(null);
  const [readByGoogle, setReadByGoogle] = useState(false);
  const [receiptResult, setReceiptResult] = useState<ParsedReceipt | null>(null);
  const [scanError, setScanError] = useState("");
  const [attachReceipt, setAttachReceipt] = useState(Boolean(expense?.receipt || waitingPhoto));

  // A new cost starts as one typed line. "All details" opens the full form with the same values.
  const [quick, setQuick] = useState(!expense && !start);
  const unfinishedKey = (group: string) => (friendId && !group ? `friend:${friendId}` : group);
  const [kept, setKept] = useState(() => (expense || start ? "" : unfinishedLine(session.accountId, unfinishedKey(initialGroupId))));
  const [line, setLine] = useState("");
  const [reading, setReading] = useState(() => readLine("", initialGroupId));

  // Before the first paint, so the box never shows empty.
  useLayoutEffect(() => {
    if (kept) typeLine(kept);
    // Only what was waiting when the form opened.
  }, []);

  useEffect(() => {
    if (!categoryTouched) setCategory(guessCategory(description));
  }, [categoryTouched, description]);

  function defaultPeople(groupId: string): Set<string> {
    const members = state.groups.find((g) => g.id === groupId)?.memberIds;
    if (members) return new Set(members);
    if (friendId) return new Set([currentPersonId, friendId]);
    const recent = [...state.expenses]
      .filter((item) => item.splits.some((split) => split.personId === currentPersonId))
      .sort((a, b) => b.createdAt - a.createdAt)
      .flatMap((item) => item.splits.map((split) => split.personId))
      .filter((id, index, values) => id !== currentPersonId && values.indexOf(id) === index)
      .slice(0, 3);
    return new Set([currentPersonId, ...recent]);
  }

  function defaultPayer(groupId: string): string {
    const members = state.groups.find((g) => g.id === groupId)?.memberIds;
    return !members || members.includes(currentPersonId) ? currentPersonId : members[0] ?? "";
  }

  /** The last cost's percentages or shares only make sense for the same people, all paying something. */
  function startingMethod(people: Set<string>, groupId: string): SplitMethod {
    const same = splitTemplate && splitTemplate.groupId === (groupId || null) && splitTemplate.splits.length === people.size
      && splitTemplate.splits.every((split) => people.has(split.personId) && split.owes > 0);
    return same ? splitTemplate.splitMethod : "equally";
  }

  function choosePeople(people: Set<string>, groupId = selectedGroupId) {
    setParticipants(people);
    setMethod(startingMethod(people, groupId));
  }

  function readLine(text: string, groupId: string) {
    const members = state.groups.find((g) => g.id === groupId)?.memberIds;
    return readQuickLine(text, {
      people: members ? state.people.filter((person) => members.includes(person.id)) : state.people,
      me: currentPersonId,
      home: homeCurrency(groupId),
    });
  }

  /** Applies only what this edit changed, so a face tapped by hand stays as it was tapped. */
  function typeLine(text: string) {
    const next = readLine(text, selectedGroupId);
    setLine(text);
    setReading(next);
    setError("");
    setDescription(next.description);
    if (next.amountText !== reading.amountText) setAmountText(next.amountText);
    if (next.currency !== reading.currency) {
      setChosenCurrency(next.currency ?? null);
      resetRate();
    }
    if (next.yesterday !== reading.yesterday) setDate(next.yesterday ? yesterday() : today());
    const payer = next.payerId === reading.payerId ? payerId : next.payerId ?? defaultPayer(selectedGroupId);
    setPayerId(payer);
    if (peopleKey(next) !== peopleKey(reading)) choosePeople(peopleIn(next, selectedGroupId, payer));
  }

  const peopleKey = ({ only, except, payerId }: typeof reading) => JSON.stringify([only, except, payerId]);

  function peopleIn({ only, except }: typeof reading, groupId: string, payer: string): Set<string> {
    const people = new Set(only ?? defaultPeople(groupId));
    for (const id of except) people.delete(id);
    // Whoever paid is always part of the split.
    return people.add(payer);
  }

  function changeQuickGroup(nextGroupId: string) {
    changeGroup(nextGroupId);
    const next = readLine(line, nextGroupId);
    setReading(next);
    setDescription(next.description);
    // A bare "$" means the group's own dollars.
    if (next.currency !== reading.currency) setChosenCurrency(next.currency ?? null);
    const payer = next.payerId ?? defaultPayer(nextGroupId);
    setPayerId(payer);
    choosePeople(peopleIn(next, nextGroupId, payer), nextGroupId);
  }

  // Closing by accident, or the phone closing the app, must not lose what was typed.
  useEffect(() => {
    if (expense || start) return;
    keepUnfinishedLine(session.accountId, unfinishedKey(selectedGroupId), line);
  }, [line, selectedGroupId]);

  function forgetLine() {
    if (!expense && !start) keepUnfinishedLine(session.accountId, unfinishedKey(selectedGroupId), "");
  }

  function initFromExpense(forMethod: SplitMethod): Record<string, string> {
    const result: Record<string, string> = {};
    if (splitTemplate && (splitTemplate.splitMethod === forMethod || (splitTemplate.splitMethod === "adjustment" && forMethod === "exact"))) {
      const abroad = isForeign(splitTemplate) && hasOriginalSplits(splitTemplate);
      const amounts = splitTemplate.splits.map((split) => (abroad ? split.owesOriginal! : split.owes));
      const percentageInputs = forMethod === "percentage"
        ? percentageInputsFromAmounts(amounts, abroad ? splitTemplate.originalAmountMinor! : splitTemplate.amount)
        : [];
      for (const [index, s] of splitTemplate.splits.entries()) {
        if (forMethod === "exact") result[s.personId] = centsToInput(amounts[index]);
        else if (forMethod === "percentage") result[s.personId] = percentageInputs[index] ?? "0";
        else result[s.personId] = String(amounts[index]);
      }
    }
    return result;
  }

  function homeCurrency(groupId: string): string {
    return expense && expense.groupId === (groupId || null)
      ? expenseCurrency(state, expense)
      : groupCurrency(state.defaultCurrency, state.groups.find((g) => g.id === groupId));
  }

  const group = state.groups.find((g) => g.id === selectedGroupId) ?? null;
  const home = homeCurrency(selectedGroupId);
  const currencies = [...new Set([home, ...ENTRY_CURRENCIES, ...(expense?.originalCurrency ? [normalizedCurrency(expense.originalCurrency)] : []), ...(start?.currency ? [normalizedCurrency(start.currency)] : [])])];

  /** A new cost starts in the currency of the last one here, preferring the person's own. */
  function defaultCurrency(groupId: string): string {
    if (expense) return originals ? normalizedCurrency(originals.originalCurrency) : homeCurrency(groupId);
    const here = state.expenses.filter((item) => item.groupId === (groupId || null)).sort((a, b) => b.createdAt - a.createdAt);
    const last = here.find((item) => item.createdBy === currentPersonId) ?? here[0];
    const recent = last?.originalCurrency && normalizedCurrency(last.originalCurrency);
    return recent && ENTRY_CURRENCIES.includes(recent) ? recent : homeCurrency(groupId);
  }
  // Settled once: a cost arriving from someone else must not change what a typed amount means.
  const [startCurrency, setStartCurrency] = useState(() => defaultCurrency(selectedGroupId));
  const currency = chosenCurrency ?? startCurrency;
  const foreign = currency !== home;

  // Costs in reais mean Brazilian receipts: get the reader for them while there is internet.
  useEffect(() => {
    if (currency === "BRL" && opensOffline && navigator.onLine) void saveReader(["por"]).catch(() => undefined);
  }, [currency, opensOffline]);

  // The saved rate only belongs to the pair it was saved for.
  const savedPair = Boolean(originals && currency === normalizedCurrency(originals.originalCurrency) && home === expenseHome);
  const keptRate = savedPair ? originals?.fx : undefined;
  const rateMode = chosenRateMode ?? (keptRate ? (keptRate.source === "card" ? "card" : "saved") : "auto");
  const chargedText = cardText ?? (keptRate?.source === "card" ? centsToInput(originals!.amount) : "");
  const auto = useRate(currency, home, date, foreign && rateMode === "auto");

  // people eligible to participate: group members, or (me + all friends) outside a group
  const candidates = useMemo(() => {
    const ids = group ? group.memberIds : state.people.map((p) => p.id);
    return ids.map((id) => peopleById.get(id)!).filter(Boolean);
  }, [group, state.people, peopleById]);

  const activeIds = candidates.map((p) => p.id).filter((id) => participants.has(id));
  // `entered` is what was typed; `amount` adds the service charge. Both are in the chosen currency.
  const entered = parseMoney(amountText);
  const withService = service && currency === "BRL";
  const shared = withService ? entered + Math.floor((entered + 5) / 10) : entered;
  // The couvert is a fixed amount for each person, and the 10% is not charged on it.
  const couvert = withService && couvertText.trim() ? parseMoney(couvertText) : 0;
  const amount = shared + couvert * activeIds.length;
  const amountValid = Number.isSafeInteger(amount) && amount > 0 && couvert >= 0;

  const charged = parseMoney(chargedText);
  const typedRate = parseRate(rateText);
  const fx = ((): FxSnapshot | null => {
    if (!foreign || !amountValid) return null;
    if (rateMode === "saved") return keptRate ?? null;
    if (rateMode === "manual") return typedRate ? { rate: typedRate, rateDate: date, source: "manual" } : null;
    if (rateMode === "card") {
      if (!(charged > 0)) return null;
      const unchanged = keptRate?.source === "card" && amount === originals!.originalAmountMinor && charged === originals!.amount;
      return unchanged ? keptRate : { rate: cardRate(amount, charged), rateDate: date, source: "card" };
    }
    return auto.status === "ready" || auto.status === "last-known" ? auto.fx : null;
  })();
  const homeAmount = fx && amountValid ? toHome(amount, fx) : null;

  // Saved shares can be reused only if read in the currency they are compared in.
  const originalUnit = Boolean(originals && currency === normalizedCurrency(originals.originalCurrency));
  const basis = originalUnit
    ? { total: originals!.originalAmountMinor, owes: (split: ExpenseSplit) => split.owesOriginal! }
    : { total: expense?.amount, owes: (split: ExpenseSplit) => split.owes };
  const keepOwedShares = Boolean(expense && !splitEdited && basis.total === amount
    && expense.splits.length === activeIds.length
    && expense.splits.every((split) => activeIds.includes(split.personId)));

  // 50 reais must not turn into 50 dollars because the form was still in dollars.
  const receiptCurrency = receiptResult?.currency && currencies.includes(receiptResult.currency) ? receiptResult.currency : currency;

  const foundItems = useMemo(() => receiptResult?.lineItems.filter((item) => item.cents > 0).slice(0, MAX_PICKS).map((item): ReceiptPick => ({ id: uid(), label: item.description.slice(0, 120), minor: item.cents, by: [] })) ?? [], [receiptResult]);
  // Items only make sense in the currency they were printed in.
  const items = foundItems.length > 1 ? (receiptCurrency === currency ? foundItems : []) : expense?.picks && (originalUnit || !originals) ? expense.picks : [];
  const canPickItems = items.length > 0 && group !== null && group !== undefined;
  const picks = useMemo(() => picking && canPickItems && !withService ? items : undefined, [canPickItems, foundItems, expense, picking, withService]);

  // computed owes per participant for the current method
  const owes = useMemo((): Map<string, number> | null => {
    if (!amountValid) return null;
    if (keepOwedShares && expense && !expense.picks) return new Map(expense.splits.map((split) => [split.personId, basis.owes(split)]));
    const split = ((): Map<string, number> | null => {
      if (picks) return sharesFromPicks(shared, activeIds, picks);
      const map = new Map<string, number>();
      if (method === "equally") {
        const parts = splitEqually(shared, activeIds.length);
        activeIds.forEach((id, i) => map.set(id, parts[i]));
        return map;
      }
      if (method === "exact") {
        let sum = 0;
        for (const id of activeIds) {
          const cents = parseMoney(exact[id] ?? "");
          if (Number.isNaN(cents)) return null;
          map.set(id, cents);
          sum += cents;
        }
        if (sum !== entered) return null;
        // Service is shared in the same proportion as what each person had.
        const parts = shareProportionally(shared, activeIds.map((id) => map.get(id)!));
        return new Map(activeIds.map((id, i) => [id, parts[i]]));
      }
      if (method === "percentage") {
        const weights: number[] = [];
        let sum = 0;
        for (const id of activeIds) {
          const value = parsePercent(percent[id] ?? "");
          if (!Number.isFinite(value) || value < 0) return null;
          weights.push(value);
          sum += value;
        }
        if (Math.abs(sum - 100) > 0.001) return null;
        const parts = splitByWeights(shared, weights);
        activeIds.forEach((id, i) => map.set(id, parts[i]));
        return map;
      }
      // shares
      const weights: number[] = [];
      for (const id of activeIds) {
        const value = Number(shares[id] ?? "1");
        if (!Number.isFinite(value) || value < 0) return null;
        weights.push(value);
      }
      if (weights.every((w) => w === 0)) return null;
      const parts = splitByWeights(shared, weights);
      activeIds.forEach((id, i) => map.set(id, parts[i]));
      return map;
    })();
    return split && couvert ? new Map([...split].map(([id, share]) => [id, share + couvert])) : split;
  }, [method, amount, entered, amountValid, activeIds, exact, percent, shares, expense, keepOwedShares, originalUnit, picks, shared, couvert]);

  const exactSum = activeIds.reduce((sum, id) => {
    const cents = parseMoney(exact[id] ?? "");
    return sum + (Number.isNaN(cents) ? 0 : cents);
  }, 0);
  const percentSum = activeIds.reduce((sum, id) => sum + (parsePercent(percent[id] ?? "") || 0), 0);
  const fullSplitId = method === "percentage"
    ? activeIds.find((id) =>
        activeIds.every((participantId) =>
          parsePercent(percent[participantId] ?? "0") === (participantId === id ? 100 : 0),
        ),
      )
    : undefined;

  function toggleParticipant(id: string) {
    setParticipants((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** A different currency or group needs its own rate. */
  function resetRate() {
    setRateMode(null);
    setCardText(null);
    setRateText("");
  }

  function changeGroup(nextGroupId: string) {
    forgetLine();
    setSelectedGroupId(nextGroupId);
    if (expense || !amountText.trim()) setStartCurrency(defaultCurrency(nextGroupId));
    resetRate();
    const nextGroup = state.groups.find((g) => g.id === nextGroupId);
    if (nextGroup) {
      setParticipants(new Set(nextGroup.memberIds));
      if (payerId && !nextGroup.memberIds.includes(payerId)) {
        setPayerId(nextGroup.memberIds.includes(currentPersonId) ? currentPersonId : nextGroup.memberIds[0] ?? "");
      }
    }
  }

  function applyEqualSplit() {
    setPicking(false); setSplitEdited(true);
    setMethod("equally");
    setError("");
  }

  function applyFullSplit(personId: string) {
    setPicking(false); setSplitEdited(true);
    setMethod("percentage");
    setPercent(
      Object.fromEntries(
        activeIds.map((id) => [id, id === personId ? "100" : "0"]),
      ),
    );
    setError("");
  }

  async function chooseReceipt(file: File | undefined) {
    if (!file) return;
    setScanning(true);
    setError("");
    setScanError("");
    setReceiptResult(null);
    setPreparedReceipt(null);
    setScanProgress(0);
    try {
      const { prepareReceiptImage, scanReceipt } = await import("../receiptOcr");
      let prepared: Awaited<ReturnType<typeof prepareReceiptImage>>;
      try {
        prepared = await prepareReceiptImage(file);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "This photo could not be opened.");
        return;
      }
      // The photo is worth keeping even when its text cannot be read.
      const photoId = uid();
      newestPhoto.current = photoId;
      setPreparedReceipt({ ...prepared, fileName: file.name, id: photoId });
      setAttachReceipt(true);
      // Extra only: a receipt without a code, or one that cannot be read, changes nothing.
      setFiscalUrl(undefined);
      void import("../fiscalReceipt").then(({ fiscalLinkIn }) => fiscalLinkIn(prepared.blob)).then((link) => { if (link && newestPhoto.current === photoId) setFiscalUrl(link); }).catch(() => undefined);
      const byGoogle = session.capabilities.readPictures && getToken && navigator.onLine && mayAskGoogle(session.accountId)
        ? await askGoogle("receipt", prepared.blob, getToken).then(({ receipt }) => receipt, () => null)
        : null;
      // Anything Google cannot do, the phone tries itself.
      const useful = byGoogle && (byGoogle.totalCents !== null || byGoogle.lineItems.length > 0);
      setReadByGoogle(Boolean(useful));
      setReceiptResult(useful ? byGoogle : await scanReceipt(prepared.blob, currency === "BRL" ? "por" : "eng", setScanProgress));
    } catch (reason) {
      setScanError(reason instanceof Error ? reason.message : "The text on this receipt could not be read.");
    } finally {
      setScanning(false);
    }
  }

  // Reading the text can take a while on an older phone, and saving does not need it.
  const preparing = scanning && !preparedReceipt;


  function useReceiptDetails() {
    if (!receiptResult) return;
    if (receiptResult.merchant) setDescription(receiptResult.merchant);
    if (receiptCurrency !== currency) {
      setChosenCurrency(receiptCurrency);
      resetRate();
    }
    if (receiptResult.totalCents) {
      setAmountText(centsToInput(receiptResult.totalCents));
      // A receipt total already includes any service charge.
      setService(false);
    }
    if (receiptResult.date) setDate(receiptResult.date);
    if (receiptResult.merchant) {
      setCategoryTouched(false);
    }
    if (quick) {
      const text = [receiptResult.merchant || description, receiptResult.totalCents ? centsToInput(receiptResult.totalCents) : amountText].filter(Boolean).join(" ");
      setLine(text);
      setReading(readLine(text, selectedGroupId));
    }
  }

  function newPhoto(bytes: ArrayBuffer): NewPhoto {
    const { id, blob, width, height, fileName } = preparedReceipt!;
    return {
      bytes,
      replaces: expense?.receipt?.id,
      receipt: {
        id,
        storagePath: `private/receipts/${session.accountId}/${id}`,
        fileName,
        mimeType: blob.type as ReceiptAttachment["mimeType"],
        sizeBytes: blob.size,
        width,
        height,
        merchant: receiptResult?.merchant || undefined,
        totalCents: receiptResult?.totalCents ?? undefined,
        receiptDate: receiptResult?.date ?? undefined,
        createdAt: Date.now(),
        createdBy: currentPersonId,
      },
    };
  }

  // A link is somewhere to go or stay, not a cost, whatever numbers are in it.
  const isPlace = POSTCARD && quick && group?.type === "trip" && group.status !== "closed" && hasLink(line);

  function saveAsPlace() {
    forgetLine();
    onClose();
    navigate(tripLink(group!.id, "places"), { state: { shared: line } });
  }

  async function save() {
    if (isPlace) return saveAsPlace();
    if (saveInProgress.current || preparing) return;
    if (!description.trim()) return setError(quick ? "Say what it was for, like “Dinner 240”." : "Enter a description.");
    if (!amountValid) return setError(quick ? "Add how much it was, like “Dinner 240”." : "Enter a valid amount greater than zero.");
    if (activeIds.length < 2) return setError("Pick at least two people to split with.");
    if (payerId && !activeIds.includes(payerId)) return setError("The payer must be one of the participants.");
    const paid = activeIds.map((id) => payerId ? (id === payerId ? amount : 0) : parseMoney(paidAmounts[id]?.trim() || "0"));
    if (paid.some((part) => !Number.isSafeInteger(part)) || paid.reduce((total, part) => total + part, 0) !== amount) {
      return setError(withService ? `The amounts paid must add up to ${formatMoney(amount, currency)}, including service.` : "The amounts paid must add up to the expense total.");
    }
    if (!owes) {
      if (method === "exact") return setError("The exact amounts must add up to the total.");
      if (method === "percentage") return setError("The percentages must add up to 100%.");
      return setError("Enter a valid split.");
    }
    if (foreign) {
      if (!fx && rateMode === "auto" && auto.status === "loading") return setError("Still getting the rate. Try Save again in a moment.");
      if (!fx) return setError("We need a rate. Type what your card charged, or type the rate.");
      if (homeAmount === null) return setError("This amount is too large.");
      if (homeAmount === 0) return setError(`That comes to less than one cent in ${home}.`);
    }
    saveInProgress.current = true;
    setSaving(true);
    setError("");
    expenseId.current ||= uid();
    try {
      const canAttach = Boolean(selectedGroupId && getToken);
      const photo = attachReceipt && canAttach && preparedReceipt ? newPhoto(await preparedReceipt.blob.arrayBuffer()) : undefined;
      const removing = !attachReceipt && canAttach && expense;
      const typed = activeIds.map((personId, index) => ({ personId, owes: owes.get(personId) ?? 0, paid: paid[index] }));
      let money: Partial<Expense> & Pick<Expense, "amount" | "splits">;
      if (foreign) {
        const abroad = typed.map((split) => ({ personId: split.personId, owesOriginal: split.owes, paidOriginal: split.paid }));
        // Nothing about the split or the total changed: keep the saved cents exactly.
        const same = savedPair && homeAmount === originals!.amount && originals!.splits.length === abroad.length
          && abroad.every((split) => originals!.splits.some((saved) => saved.personId === split.personId
            && saved.owesOriginal === split.owesOriginal && saved.paidOriginal === split.paidOriginal));
        money = {
          amount: homeAmount!,
          originalCurrency: currency,
          originalAmountMinor: amount,
          fx: fx!,
          splits: same
            ? abroad.map((split) => originals!.splits.find((saved) => saved.personId === split.personId)!)
            : splitsFromOriginals(homeAmount!, abroad),
        };
      } else if (expense && !originals && expense.originalCurrency && normalizedCurrency(expense.originalCurrency) !== expenseHome) {
        // An older foreign cost without shares: its original amount and rate stay as they are.
        money = { amount, splits: typed };
      } else {
        money = { amount, originalCurrency: home, originalAmountMinor: amount, fx: identityFx(home, date), splits: typed };
      }
      const record: Expense = {
        ...expense,
        id: expenseId.current,
        description: description.trim(),
        category,
        paidWith,
        fiscalUrl,
        date,
        groupId: selectedGroupId || null,
        homeCurrency: home,
        picks,
        splitMethod: picks ? "exact" : keepOwedShares && expense && !expense.picks ? expense.splitMethod : method,
        notes: notes.trim() || undefined,
        // A new photo joins later, once it has been sent; until then the old one stays.
        receipt: removing ? undefined : expense?.receipt,
        createdAt: expense?.createdAt ?? Date.now(),
        createdBy: expense?.createdBy ?? currentPersonId,
        ...(start && selectedGroupId === groupId && { tripItemId: start.tripItemId }),
        ...money,
      };
      await saveExpense(expense
        ? { type: "updateExpense", expense: record, removedReceiptId: removing ? expense.receipt?.id ?? waitingPhoto?.id : undefined }
        : { type: "addExpense", expense: record }, removing ? null : photo);
    } catch (reason) {
      saveInProgress.current = false;
      setSaving(false);
      setError(reason instanceof Error ? reason.message : "This expense could not be saved.");
      return;
    }
    forgetLine();
    onClose();
  }

  function cancel() {
    forgetLine();
    onClose();
  }

  // Shown by both the one-line view and the full form.
  const serviceToggle = (
    <>
      {currency === "BRL" && (
        <label className="toggle-line service-toggle">
          <input type="checkbox" role="switch" checked={service} onChange={(e) => setService(e.target.checked)} />
          10% serviço
        </label>
      )}
      {withService && (
        <label className="split-line couvert-line">
          <span className="name">Couvert per person <small className="field-help">Music or bread, if they charge it</small></span>
          <input type="text" inputMode="decimal" placeholder="0.00" value={couvertText} onChange={(event) => setCouvertText(event.target.value)} />
        </label>
      )}
      {withService && amountValid && <p className="service-total">Total{couvert > 0 ? " with service and couvert" : " with service"}: <strong>{formatMoney(amount, currency)}</strong></p>}
    </>
  );
  const pot = selectedGroupId ? cashPots(state, selectedGroupId).find((item) => item.currency === currency) : undefined;
  const holder = pot?.holders.find((item) => activeIds.includes(item.personId) && item.left > 0) ?? pot?.holders[0];
  function payWith(way: PaidWith) {
    setPaidWith(paidWith === way ? undefined : way);
    if (way !== "pot" || paidWith === "pot" || !holder) return;
    // The cash still belongs to whoever took it out, so spending it is them paying.
    setPayerId(holder.personId);
    if (!participants.has(holder.personId)) setParticipants(new Set([...participants, holder.personId]));
  }
  const waysToPay: Array<[PaidWith, string]> = [["card", "Card"], ["pix", "Pix"], ["cash", "Cash"], ...(pot || paidWith === "pot" ? [["pot", "Cash pot"] as [PaidWith, string]] : [])];
  const paidWithChips = (
    <div className="field">
      <span className="field-label" id={`${fieldId}-paid-with`}>Paid with</span>
      <div className="chip-row" role="group" aria-labelledby={`${fieldId}-paid-with`}>
        {waysToPay.map(([way, label]) => <button key={way} type="button" className={`chip ${paidWith === way ? "on" : ""}`} aria-pressed={paidWith === way} onClick={() => payWith(way)}>{label}</button>)}
      </div>
      {paidWith === "pot" && pot && holder && payerId === holder.personId && (
        <small className="field-help">{holder.personId === currentPersonId ? "Your" : `${peopleById.get(holder.personId)?.name ?? "Someone"}'s`} cash, {formatMoney(Math.max(0, holder.left), currency)} left before this.</small>
      )}
    </div>
  );
  const ratePanel = foreign && (
    <div className="fx-panel">
      <p role="status">
        {homeAmount !== null && <strong>{formatMoney(homeAmount, home)} · </strong>}
        {rateMode === "auto" && auto.status === "loading" && "Getting the rate…"}
        {rateMode === "auto" && auto.status === "none" && "No rate available right now. Type what your card charged, or type the rate."}
        {rateMode === "auto" && auto.status === "ready" && `${formatRate(auto.fx.rate, currency, home)} · ${rateSource(auto.fx)}`}
        {rateMode === "auto" && auto.status === "last-known" && `${formatRate(auto.fx.rate, currency, home)} · Last known ${rateSource(auto.fx)}`}
        {rateMode === "saved" && keptRate && `${formatRate(keptRate.rate, currency, home)} · ${rateSource(keptRate)}`}
        {rateMode === "card" && (fx ? `${formatRate(fx.rate, currency, home)} · ${rateSource(fx)}` : `Enter the ${home} amount on your card statement.`)}
        {rateMode === "manual" && (fx ? `${formatRate(fx.rate, currency, home)} · ${rateSource(fx)}` : "Enter the rate.")}
      </p>
      <div className="quick-action-row">
        <button type="button" className={`chip ${rateMode === "card" ? "on" : ""}`} aria-pressed={rateMode === "card"} onClick={() => setRateMode("card")}>My card charged</button>
        <button type="button" className={`chip ${rateMode === "manual" ? "on" : ""}`} aria-pressed={rateMode === "manual"} onClick={() => setRateMode("manual")}>Type the rate</button>
        {rateMode !== "auto" && <button type="button" className="chip" onClick={() => setRateMode("auto")}>Use the rate for this date</button>}
      </div>
      {rateMode === "card" && (
        <label className="split-line">
          <span className="name">Card charged ({home})</span>
          <input type="text" inputMode="decimal" placeholder="0.00" value={chargedText} onChange={(e) => setCardText(e.target.value)} />
        </label>
      )}
      {rateMode === "manual" && (
        <label className="split-line">
          <span className="name">{currencyPrefix(currency).trim()} 1 in {home}</span>
          <input type="text" inputMode="decimal" placeholder="0.25" value={rateText} onChange={(e) => setRateText(e.target.value)} />
        </label>
      )}
    </div>
  );
  // One line is enough while the rate looks after itself.
  const quickRate = !foreign || !amountValid ? null
    : rateMode === "auto" && auto.status === "loading" ? <p className="quick-rate" role="status">Getting the rate…</p>
      : rateMode === "auto" && homeAmount !== null && fx
        ? <p className="quick-rate" role="status"><strong>{formatMoney(homeAmount, home)}</strong> · {formatRate(fx.rate, currency, home)} · {auto.status === "last-known" && "Last known "}{rateSource(fx)}</p>
        : ratePanel;
  const receiptPicker = (
    <label className="btn btn-secondary receipt-picker">
      {scanning ? (scanProgress ? `Scanning ${Math.round(scanProgress * 100)}%` : "Reading…") : "Choose receipt image"}
      <input type="file" accept="image/*" capture="environment" disabled={scanning} onChange={(event) => void chooseReceipt(event.target.files?.[0])} />
    </label>
  );
  const receiptDetails = (
    <>
      {receiptResult && (
        <div className="receipt-suggestion">
          <strong>{readByGoogle ? "Suggested by Google. Check it" : "Suggested details"}</strong>
          <span>{receiptResult.merchant || "Merchant not found"}</span>
          <span>{receiptResult.totalCents ? formatMoney(receiptResult.totalCents, receiptCurrency) : "Total not found"}</span>
          <span>{receiptResult.date ?? "Date not found"}</span>
          <button className="btn btn-secondary" type="button" onClick={useReceiptDetails}>Use these details</button>
          {receiptResult.totalCents !== null && receiptResult.sumCents !== null && (
            <p className="field-help">
              {receiptResult.sumCents === receiptResult.totalCents
                ? "The lines on the receipt add up to this total."
                : `The lines we could read add up to ${formatMoney(receiptResult.sumCents, receiptCurrency)}, so check the total.`}
            </p>
          )}
        </div>
      )}
      {fiscalUrl && <a className="receipt-link" href={fiscalUrl} target="_blank" rel="noopener noreferrer">Open the official receipt <span>gov.br</span></a>}
      {canPickItems && (
        <label className="toggle-line">
          <input type="checkbox" checked={picking} onChange={(event) => { setPicking(event.target.checked); setSplitEdited(true); }} />
          <span>
            Let everyone pick their own items
            <small className="field-help">{items.length} items. Each person ticks theirs on their own phone, and until then everyone shares them.</small>
          </span>
        </label>
      )}
      {scanError && <p className="form-error" role="alert">{scanError}{preparedReceipt && " You can still attach the photo."}</p>}
      {(preparedReceipt || waitingPhoto || expense?.receipt) && (
        <label className="toggle-line">
          <input type="checkbox" checked={attachReceipt && Boolean(selectedGroupId && getToken)} onChange={(event) => setAttachReceipt(event.target.checked)} disabled={!selectedGroupId || !getToken} />
          <span>
            Keep the photo with this cost
            <small className="field-help">{selectedGroupId ? "Everyone in the group can see it. Without internet, it is sent later." : "Choose a group to attach a photo."}</small>
          </span>
        </label>
      )}
    </>
  );

  return (
    <Modal
      title={expense ? "Edit expense" : "Add an expense"}
      onClose={() => { if (!saveInProgress.current) onClose(); }}
      closeDisabled={saving}
      footer={
        <>
          <button className="btn btn-secondary" type="button" onClick={cancel} disabled={saving}>
            Cancel
          </button>
          <button className="btn btn-primary" type="button" onClick={() => void save()} disabled={saving || preparing}>
            {saving ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      {error && <div className="form-error" role="alert">{error}</div>}
      {saving && <span className="sr-only" role="status">Saving expense…</span>}

      <fieldset className="expense-form-fields" disabled={saving}>
      {quick ? (
        <QuickAdd
          id={fieldId}
          line={line}
          onLine={typeLine}
          onEnter={() => void save()}
          onStartOver={kept && line === kept ? () => { setKept(""); typeLine(""); } : undefined}
          amount={amountValid ? amount : null}
          currency={currency}
          currencies={currencies}
          onCurrency={(code) => { setChosenCurrency(code); resetRate(); }}
          category={category}
          when={date === today() ? "Today" : date === yesterday() ? "Yesterday" : Object.values(monthDay(date)).join(" ")}
          people={candidates}
          included={participants}
          owes={owes}
          me={currentPersonId}
          payerId={payerId}
          onPayer={(id) => { setPayerId(id); if (!participants.has(id)) choosePeople(new Set([...participants, id])); }}
          onToggle={(id) => choosePeople(new Set(participants.has(id) ? activeIds.filter((other) => other !== id) : [...activeIds, id]))}
          groups={state.groups.filter((item) => item.status !== "closed")}
          groupId={selectedGroupId}
          onGroup={changeQuickGroup}
          hints={[
            ...reading.unsure.map((name) => `Not sure who “${name}” is. Tap the faces instead.`),
            ...(reading.except.includes(payerId) ? ["Whoever paid is always part of the split."] : []),
          ]}
          onPlace={isPlace ? saveAsPlace : undefined}
          onSplitEvenly={method === "equally" ? undefined : () => setMethod("equally")}
          onAllDetails={() => setQuick(false)}
          money={<>{serviceToggle}{pot && pot.left > 0 && paidWithChips}{quickRate}</>}
          photoButton={receiptPicker}
          photo={(receiptResult || scanError || preparedReceipt) && <div className="field receipt-field">{receiptDetails}</div>}
        />
      ) : (
      <>
      <div className="field">
        <label htmlFor={`${fieldId}-description`}>Description</label>
        <input
          id={`${fieldId}-description`}
          type="text"
          value={description}
          placeholder="Enter a description"
          onChange={(e) => setDescription(e.target.value)}
          autoFocus
        />
      </div>

      <div className="field">
        <label htmlFor={`${fieldId}-amount`}>Amount</label>
        <div className="amount-input">
          <select
            className="currency"
            aria-label="Currency"
            value={currency}
            onChange={(e) => { setChosenCurrency(e.target.value); resetRate(); }}
          >
            {currencies.map((code) => <option key={code} value={code}>{currencyLabel(code)}</option>)}
          </select>
          <input
            id={`${fieldId}-amount`}
            type="text"
            inputMode="decimal"
            value={amountText}
            placeholder="0.00"
            onChange={(e) => setAmountText(e.target.value)}
          />
        </div>
        {serviceToggle}
      </div>

      {ratePanel}

      {paidWithChips}

      <div className="field">
        <span className="field-label" id={`${fieldId}-participants`}>People</span>
        <div className="chip-row" role="group" aria-labelledby={`${fieldId}-participants`}>
          {candidates.map((p) => {
            const isPayer = p.id === payerId || (!payerId && parseMoney(paidAmounts[p.id] ?? "") > 0);
            const label = p.id === currentPersonId ? "You" : p.name;
            return (
              <button
                key={p.id}
                type="button"
                className={`chip ${participants.has(p.id) ? "on" : ""}`}
                aria-label={isPayer ? `${label}, payer and participant` : label}
                aria-pressed={participants.has(p.id)}
                disabled={isPayer}
                title={isPayer ? "The payer must be included in the split." : undefined}
                onClick={() => toggleParticipant(p.id)}
              >
                <Avatar person={p} size={18} /> {label}
              </button>
            );
          })}
        </div>
        <small className="muted-copy">Anyone who paid must be included in the split.</small>
      </div>

      <div className="field-pair">
        <div className="field">
          <label htmlFor={`${fieldId}-group`}>Group</label>
          <select id={`${fieldId}-group`} value={selectedGroupId} onChange={(e) => changeGroup(e.target.value)}>
            <option value="">No group</option>
            {state.groups.filter((item) => item.status !== "closed").map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${fieldId}-payer`}>Paid by</label>
          <select id={`${fieldId}-payer`} value={payerId} onChange={(e) => setPayerId(e.target.value)}>
            {!payerId && <option value="">Multiple payers</option>}
            {candidates.filter((person) => participants.has(person.id)).map((person) => <option key={person.id} value={person.id}>{person.id === currentPersonId ? "You" : person.name}</option>)}
          </select>
        </div>
      </div>
      {!payerId && (
        <div className="field">
          <span className="field-label" id={`${fieldId}-paid-amounts`}>Amounts paid</span>
          {withService && amountValid && <small className="muted-copy">Add up to {formatMoney(amount, currency)}, including service.</small>}
          <div className="split-grid" role="group" aria-labelledby={`${fieldId}-paid-amounts`}>
            {activeIds.map((id) => (
              <label className="split-line" key={id}>
                <span className="name">{id === currentPersonId ? "You" : peopleById.get(id)?.name}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={paidAmounts[id] ?? ""}
                  placeholder="0.00"
                  onChange={(event) => setPaidAmounts((previous) => ({ ...previous, [id]: event.target.value }))}
                />
              </label>
            ))}
          </div>
        </div>
      )}

      <details className="expense-advanced">
        <summary>Split details, date, category, notes, and receipt</summary>

      <div className="field">
        <label htmlFor={`${fieldId}-date`}>Date</label>
        <DatePicker id={`${fieldId}-date`} value={date} onChange={setDate} />
      </div>

      <div className="field category-field">
        <span className="field-label" id={`${fieldId}-category`}>Category</span>
        <div className="category-picker" role="radiogroup" aria-labelledby={`${fieldId}-category`}>
          {CATEGORIES.map((item) => {
            const selected = category === item;
            return (
              <button
                key={item}
                type="button"
                className={`category-card activity-icon-${item} ${selected ? "selected" : ""}`}
                role="radio"
                aria-checked={selected}
                onClick={() => { setCategory(item); setCategoryTouched(true); }}
              >
                <CategoryIcon category={item} size={25} />
                <span>{CATEGORY_META[item].label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {group && activeIds.length >= 2 && (
        <div className="field quick-setup">
          <span className="field-label" id={`${fieldId}-quick-setup`}>Quick split</span>
          <div className="quick-action-row" role="group" aria-labelledby={`${fieldId}-quick-setup`}>
            <button
              type="button"
              className={`chip quick-action ${method === "equally" ? "on" : ""}`}
              aria-pressed={method === "equally"}
              onClick={applyEqualSplit}
            >
              {activeIds.length === 2 ? "50/50" : "Split evenly"}
            </button>
            {activeIds.map((id) => {
              const person = peopleById.get(id);
              const name = id === currentPersonId ? "you" : person?.name ?? "member";
              return (
                <button
                  key={id}
                  type="button"
                  className={`chip quick-action ${fullSplitId === id ? "on" : ""}`}
                  aria-pressed={fullSplitId === id}
                  onClick={() => applyFullSplit(id)}
                >
                  <Avatar person={person} size={18} /> 100% {name}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="field">
        <span className="field-label" id={`${fieldId}-split-method`}>Split</span>
        <div className="split-tabs" role="group" aria-labelledby={`${fieldId}-split-method`}>
          {METHOD_LABELS.map((m) => (
            <button
              key={m.id}
              type="button"
              className={method === m.id ? "on" : ""}
              aria-pressed={method === m.id}
              onClick={() => {
                if (m.id !== method) {
                  setPicking(false); setSplitEdited(true);
                  setMethod(m.id);
                }
              }}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="split-grid">
        {activeIds.map((id) => {
          const person = peopleById.get(id);
          return (
            <div key={id} className="split-line">
              <span className="name">
                <Avatar person={person} size={22} /> {person?.name}
              </span>
              {method === "equally" && (
                <span className="calc">
                  {amountValid && owes ? formatMoney(owes.get(id) ?? 0, currency) : "—"}
                </span>
              )}
              {method === "exact" && (
                <input
                  aria-label={`${person?.name ?? "Participant"} exact amount`}
                  type="text"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={exact[id] ?? ""}
                  onChange={(e) => { setPicking(false); setSplitEdited(true); setExact({ ...exact, [id]: e.target.value }); }}
                />
              )}
              {method === "percentage" && (
                <>
                  <input
                    aria-label={`${person?.name ?? "Participant"} percentage`}
                    type="text"
                    inputMode="decimal"
                    placeholder="0"
                    value={percent[id] ?? ""}
                    onChange={(e) => { setPicking(false); setSplitEdited(true); setPercent({ ...percent, [id]: e.target.value }); }}
                  />
                  <span className="calc">{owes ? formatMoney(owes.get(id) ?? 0, currency) : "%"}</span>
                </>
              )}
              {method === "shares" && (
                <>
                  <input
                    aria-label={`${person?.name ?? "Participant"} shares`}
                    type="number"
                    min="0"
                    placeholder="1"
                    value={shares[id] ?? "1"}
                    onChange={(e) => { setPicking(false); setSplitEdited(true); setShares({ ...shares, [id]: e.target.value }); }}
                  />
                  <span className="calc">{owes ? formatMoney(owes.get(id) ?? 0, currency) : "—"}</span>
                </>
              )}
            </div>
          );
        })}
        {method === "exact" && amountValid && (
          <div className={`split-hint ${exactSum !== entered ? "bad" : ""}`}>
            {formatMoney(exactSum, currency)} of {formatMoney(entered, currency)} entered
            {exactSum !== entered && ` · ${formatMoney(Math.abs(entered - exactSum), currency)} ${exactSum > entered ? "over" : "left"}`}
            {withService && " · service is shared in proportion"}
          </div>
        )}
        {method === "percentage" && (
          <div className={`split-hint ${Math.abs(percentSum - 100) > 0.001 ? "bad" : ""}`}>
            {percentSum}% of 100% entered
          </div>
        )}
      </div>

      <div className="field">
        <label htmlFor={`${fieldId}-notes`}>Notes (optional)</label>
        <textarea id={`${fieldId}-notes`} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <div className="field receipt-field">
        <span className="field-label">Receipt scan</span>
        <p className="field-help">The text is read on this device. Nothing is saved until you press Save.</p>
        {receiptPicker}
        {receiptDetails}
      </div>
      </details>
      </>
      )}
      </fieldset>
    </Modal>
  );
}
