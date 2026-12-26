import { useMemo, useState } from "react";
import type { Expense, Settlement, PaidWith } from "../types";
import { photoBlob } from "../photos";
import { useStore } from "../store";
import { isFiscalLink } from "../fiscalReceipt";
import { ItemPicker } from "./ItemPicker";
import { formatMoney, splitEqually } from "../utils/money";
import {
  expenseCurrency, formatRate, hasOriginalSplits, isForeign, normalizedCurrency, rateSource, settlementCurrency, splitsFromOriginals,
} from "../utils/currency";
import { monthDay, monthLabel } from "../utils/dates";
import { CATEGORY_META } from "../utils/categories";
import { Avatar } from "./Avatar";
import { DeferredAddExpenseModal, preloadAddExpenseModal } from "./DeferredAddExpenseModal";
import { CategoryIcon, PaymentIcon } from "./Icons";
import { SocialThread } from "./SocialThread";
import { ConfirmDialog } from "./Dialog";

type FeedItem =
  | { kind: "expense"; date: string; createdAt: number; expense: Expense }
  | { kind: "settlement"; date: string; createdAt: number; settlement: Settlement };

export const PAID_WITH: Record<PaidWith, string> = { card: "card", pix: "Pix", cash: "cash", pot: "the cash pot" };

export function ExpenseList({
  expenses,
  settlements,
  emptyMessage,
  showCategory = false,
  showNotes = false,
  readOnly = false,
  openFirst = null,
}: {
  expenses: Expense[];
  settlements: Settlement[];
  emptyMessage: string;
  showCategory?: boolean;
  showNotes?: boolean;
  readOnly?: boolean;
  /** Id of the cost to show opened. */
  openFirst?: string | null;
}) {
  const { state, dispatch, peopleById, currentPersonId, getToken, photos } = useStore();
  const [openId, setOpenId] = useState<string | null>(openFirst);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [deleting, setDeleting] = useState<Expense | null>(null);
  const [deletingSettlement, setDeletingSettlement] = useState<Settlement | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);

  function openPhoto(photo: Blob) {
    const url = URL.createObjectURL(photo);
    window.open(url, "_blank", "noopener,noreferrer");
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  async function openReceipt(expense: Expense) {
    if (!expense.receipt || !getToken) return;
    try {
      const token = await getToken();
      const response = await fetch(`/api/receipts/${encodeURIComponent(expense.receipt.id)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Receipt could not be opened.");
      openPhoto(await response.blob());
      setReceiptError(null);
    } catch (error) {
      setReceiptError(!navigator.onLine ? "Connect to the internet to see this photo." : error instanceof Error ? error.message : "Receipt could not be opened.");
    }
  }

  function applyQuickSplit(expense: Expense, personId?: string) {
    // A cost entered abroad is split in its own currency first, then the home cents follow.
    const originalTotal = isForeign(expense) && hasOriginalSplits(expense) ? expense.originalAmountMinor : undefined;
    const total = originalTotal ?? expense.amount;
    const equalShares = personId ? null : splitEqually(total, expense.splits.length);
    const owes = expense.splits.map((split, index) => personId
      ? split.personId === personId ? total : 0
      : equalShares?.[index] ?? 0);
    dispatch({
      type: "updateExpense",
      expense: {
        ...expense,
        picks: undefined,
        splitMethod: personId ? "percentage" : "equally",
        splits: originalTotal
          ? splitsFromOriginals(expense.amount, expense.splits.map((split, index) => ({ ...split, owesOriginal: owes[index] })))
          : expense.splits.map((split, index) => ({ ...split, owes: owes[index] })),
      },
    });
  }

  const items = useMemo(() => {
    const feed: FeedItem[] = [
      ...expenses.map((e) => ({
        kind: "expense" as const,
        date: e.date,
        createdAt: e.createdAt,
        expense: e,
      })),
      ...settlements.map((s) => ({
        kind: "settlement" as const,
        date: s.date,
        createdAt: s.createdAt,
        settlement: s,
      })),
    ];
    feed.sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : a.date < b.date ? 1 : -1));
    return feed;
  }, [expenses, settlements]);

  if (items.length === 0) {
    return (
      <div className="empty-state">
        <div className="big"><CategoryIcon category="other" size={30} /></div>
        <div>{emptyMessage}</div>
      </div>
    );
  }

  let lastMonth = "";
  return (
    <div>
      {items.map((item) => {
        const month = monthLabel(item.date);
        const header =
          month !== lastMonth ? <div className="month-header">{month}</div> : null;
        lastMonth = month;

        if (item.kind === "settlement") {
          const s = item.settlement;
          const settlementReadOnly = readOnly || Boolean(s.groupId && state.groups.find((group) => group.id === s.groupId)?.status === "closed");
          const from = peopleById.get(s.fromId);
          const to = peopleById.get(s.toId);
          const { month: m, day } = monthDay(s.date);
          return (
            <div key={`s-${s.id}`}>
              {header}
              <div className="settlement-row">
                <div className="date">
                  <div className="month">{m}</div>
                  <div className="day">{day}</div>
                </div>
                <div className="cash payment-icon"><PaymentIcon size={20} /></div>
                <div style={{ flex: 1 }}>
                  <strong>{from?.id === currentPersonId ? "You" : from?.name}</strong> paid{" "}
                  <strong>{to?.id === currentPersonId ? "you" : to?.name}</strong> {formatMoney(s.amount, settlementCurrency(state, s))}
                </div>
                {!settlementReadOnly && <button
                  className="btn-link-danger"
                  type="button"
                  aria-label={`Delete payment from ${from?.id === currentPersonId ? "you" : from?.name ?? "member"} to ${to?.id === currentPersonId ? "you" : to?.name ?? "member"}`}
                  title="Delete payment"
                  onClick={() => setDeletingSettlement(s)}
                >
                  ×
                </button>}
              </div>
            </div>
          );
        }

        const e = item.expense;
        const { month: m, day } = monthDay(e.date);
        const currency = expenseCurrency(state, e);
        // Set when the cost was entered in another currency; every figure then shows both.
        const abroad = isForeign({ originalCurrency: e.originalCurrency, homeCurrency: currency }) && e.originalAmountMinor
          ? normalizedCurrency(e.originalCurrency) : null;
        const alongside = (minor: number | undefined) => (abroad && minor != null ? ` (${formatMoney(minor, abroad)})` : "");
        const payers = e.splits.filter((s) => s.paid > 0);
        const payerName = (personId: string) => personId === currentPersonId ? "You" : peopleById.get(personId)?.name ?? "A member";
        const mySplit = e.splits.find((s) => s.personId === currentPersonId);
        const myNet = mySplit ? mySplit.paid - mySplit.owes : 0;
        const involved = !!mySplit;
        const groupName = e.groupId
          ? state.groups.find((g) => g.id === e.groupId)?.name
          : undefined;
        const expenseReadOnly = readOnly || Boolean(e.groupId && state.groups.find((group) => group.id === e.groupId)?.status === "closed");
        const isOpen = openId === e.id;
        const notePreview = e.notes?.replace(/^Imported from Wanderlog:\s*/i, "") ?? "No note";
        const share = (split: Expense["splits"][number]) => (abroad ? split.owesOriginal : undefined) ?? split.owes;
        const fullSplitId = e.splits.find(
          (split) =>
            share(split) > 0 &&
            e.splits.every((candidate) => candidate.personId === split.personId || share(candidate) === 0),
        )?.personId;

        return (
          <div key={e.id}>
            {header}
            <div
              className="expense-row"
              role="button"
              tabIndex={0}
              aria-expanded={isOpen}
              aria-controls={`expense-detail-${e.id}`}
              onClick={() => setOpenId(isOpen ? null : e.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setOpenId(isOpen ? null : e.id);
                }
              }}
            >
              <div className="date">
                <div className="month">{m}</div>
                <div className="day">{day}</div>
              </div>
              <div className={`cat activity-icon-${e.category}`}>
                <CategoryIcon category={e.category} size={20} />
              </div>
              <div className="desc">
                <div className="title">{e.description}</div>
                {(showCategory || groupName) && (
                  <div className="where">
                    {showCategory && <span className="category-copy">{CATEGORY_META[e.category].label}</span>}
                    {showCategory && groupName && <span aria-hidden="true"> · </span>}
                    {groupName && <span>{groupName}</span>}
                  </div>
                )}
              </div>
              {showNotes && (
                <div className="row-note" title={e.notes ?? "No note"} aria-label={`Note: ${e.notes ?? "No note"}`}>
                  <span>note</span>
                  <strong className={e.notes ? "" : "empty"}>{notePreview}</strong>
                </div>
              )}
              <div className="fig">
                <div className="fig-label">
                  {payers.length === 1 ? `${payerName(payers[0].personId)} paid` : "Total paid"}
                </div>
                <div className="fig-value">{formatMoney(e.amount, currency)}</div>
                {abroad && <div className="fig-label">{formatMoney(e.originalAmountMinor!, abroad)}</div>}
              </div>
              <div className="fig">
                {!involved ? (
                  <div className="fig-label">not involved</div>
                ) : myNet === 0 ? (
                  <div className="fig-label">no balance</div>
                ) : (
                  <>
                    <div className="fig-label">{myNet > 0 ? "you lent" : "you borrowed"}</div>
                    <div className={`fig-value ${myNet > 0 ? "pos" : "neg"}`}>
                      {formatMoney(Math.abs(myNet), currency)}
                    </div>
                  </>
                )}
              </div>
            </div>
            {isOpen && (
              <div className="expense-detail" id={`expense-detail-${e.id}`}>
                <div>
                  {payers.map(({ personId, paid, paidOriginal }, index) => (
                    <span key={personId}>
                      {index > 0 && " · "}<strong>{payerName(personId)}</strong> paid {formatMoney(paid, currency)}{alongside(paidOriginal)}
                    </span>
                  ))}
                  {e.notes && <span className="detail-note">, “{e.notes}”</span>}
                </div>
                {abroad && (
                  <p className="fx-note">
                    Entered as {formatMoney(e.originalAmountMinor!, abroad)}
                    {e.fx && e.fx.source !== "identity" && ` · ${formatRate(e.fx.rate, abroad, currency)} · ${rateSource(e.fx)}`}
                  </p>
                )}
                {e.receipt && (
                  <button className="receipt-link" type="button" onClick={() => void openReceipt(e)}>
                    View private receipt <span>{Math.ceil(e.receipt.sizeBytes / 1024)} KB</span>
                  </button>
                )}
                {photos.waiting.filter((photo) => photo.expenseId === e.id && photo.id !== e.receipt?.id).map((photo) => (
                  <button key={photo.id} className="receipt-link" type="button" onClick={() => openPhoto(photoBlob(photo))}>
                    View receipt photo <span>Not sent yet</span>
                  </button>
                ))}
                {receiptError && <p className="form-error" role="status">{receiptError}</p>}
                {e.paidWith && <p className="fx-note">Paid with {PAID_WITH[e.paidWith]}</p>}
                {isFiscalLink(e.fiscalUrl) && <a className="receipt-link" href={e.fiscalUrl} target="_blank" rel="noopener noreferrer">Open the official receipt <span>gov.br</span></a>}
                {e.picks && <ItemPicker expense={e} readOnly={expenseReadOnly} />}
                <ul className="breakdown">
                  {e.splits.map((s) => {
                    const person = peopleById.get(s.personId);
                    return (
                      <li key={s.personId}>
                        <Avatar person={person} size={20} />
                        {person?.id === currentPersonId ? "You owe" : `${person?.name} owes`}{" "}
                        {formatMoney(s.owes, currency)}{alongside(s.owesOriginal)}
                      </li>
                    );
                  })}
                </ul>
                {!expenseReadOnly && e.groupId && e.splits.length >= 2 && (
                  <div className="inline-quick-split">
                    <span className="field-label" id={`quick-split-${e.id}`}>Quick split</span>
                    <div className="quick-action-row" role="group" aria-labelledby={`quick-split-${e.id}`}>
                      <button
                        type="button"
                        className={`chip quick-action ${e.splitMethod === "equally" ? "on" : ""}`}
                        aria-pressed={e.splitMethod === "equally"}
                        onClick={() => applyQuickSplit(e)}
                      >
                        {e.splits.length === 2 ? "50/50" : "Split evenly"}
                      </button>
                      {e.splits.map((split) => {
                        const person = peopleById.get(split.personId);
                        const name = split.personId === currentPersonId ? "you" : person?.name ?? "member";
                        return (
                          <button
                            key={split.personId}
                            type="button"
                            className={`chip quick-action ${fullSplitId === split.personId ? "on" : ""}`}
                            aria-pressed={fullSplitId === split.personId}
                            onClick={() => applyQuickSplit(e, split.personId)}
                          >
                            <Avatar person={person} size={18} /> 100% {name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                {!expenseReadOnly && <div className="actions">
                  <button
                    className="btn btn-secondary"
                    type="button"
                    onPointerEnter={preloadAddExpenseModal}
                    onFocus={preloadAddExpenseModal}
                    onPointerDown={preloadAddExpenseModal}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setEditing(e);
                    }}
                  >
                    Edit
                  </button>
                  <button
                    className="btn-link-danger"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setDeleting(e);
                    }}
                  >
                    Delete expense
                  </button>
                </div>}
                {e.groupId && <SocialThread groupId={e.groupId} scope="expense" scopeId={e.id} readOnly={expenseReadOnly} />}
              </div>
            )}
          </div>
        );
      })}
      {editing && <DeferredAddExpenseModal expense={editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmDialog
          title="Delete expense?"
          description={`Delete "${deleting.description}"? This cannot be undone.`}
          confirmLabel="Delete expense"
          tone="danger"
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            dispatch({ type: "deleteExpense", expenseId: deleting.id });
            setDeleting(null);
          }}
        />
      )}
      {deletingSettlement && (
        <ConfirmDialog
          title="Delete payment?"
          description={`Delete the ${formatMoney(deletingSettlement.amount, settlementCurrency(state, deletingSettlement))} payment? This cannot be undone.`}
          confirmLabel="Delete payment"
          tone="danger"
          onCancel={() => setDeletingSettlement(null)}
          onConfirm={() => {
            dispatch({ type: "deleteSettlement", settlementId: deletingSettlement.id });
            setDeletingSettlement(null);
          }}
        />
      )}
    </div>
  );
}
