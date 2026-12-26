import { useId, useMemo, useRef, useState } from "react";
import { uid, useStore } from "../store";
import { buildLedger, rawDebts, simplifyDebts } from "../utils/balances";
import { groupCurrency } from "../utils/currency";
import { centsToInput, exactMoney as formatMoney, parseMoney } from "../utils/money";
import { isValidCalendarDate, today } from "../utils/dates";
import type { CurrencyCode } from "../types";
import { Modal } from "./Modal";

export interface SettlementPrefill {
  fromId: string;
  toId: string;
  amount: number;
  currency?: CurrencyCode;
}

interface Props {
  onClose: () => void;
  groupId?: string | null;
  /** prefill: who pays whom and how much (cents) */
  prefill?: SettlementPrefill;
}

export function SettleUpModal({ onClose, groupId, prefill }: Props) {
  const { state, dispatch, currentPersonId } = useStore();
  const fieldId = useId();
  const dateInput = useRef<HTMLInputElement>(null);
  const group = state.groups.find((g) => g.id === groupId) ?? null;
  const currency = group ? groupCurrency(state.defaultCurrency, group) : prefill?.currency ?? groupCurrency(state.defaultCurrency);
  const people = (group ? group.memberIds : state.people.map((p) => p.id)).map(
    (id) => state.people.find((p) => p.id === id)!,
  );
  const remainingDebts = useMemo(() => {
    if (!group) return [];
    const ledger = buildLedger(state, { groupId: group.id });
    return group.simplifyDebts ? simplifyDebts(ledger) : rawDebts(ledger);
  }, [group, state]);
  const defaultPayment =
    prefill ?? (remainingDebts.length === 1 ? remainingDebts[0] : undefined);

  const [fromId, setFromId] = useState(defaultPayment?.fromId ?? currentPersonId);
  const [toId, setToId] = useState(
    defaultPayment?.toId ??
      people.find((p) => p.id !== (defaultPayment?.fromId ?? currentPersonId))?.id ??
      "",
  );
  const [amountText, setAmountText] = useState(
    defaultPayment?.amount ? centsToInput(defaultPayment.amount) : "",
  );
  const [date, setDate] = useState(today());
  const [error, setError] = useState("");
  const [dateInvalid, setDateInvalid] = useState(false);

  function useRemainingBalance(debt: (typeof remainingDebts)[number]) {
    setFromId(debt.fromId);
    setToId(debt.toId);
    setAmountText(centsToInput(debt.amount));
    setError("");
  }

  function save() {
    const amount = parseMoney(amountText);
    if (fromId === toId) return setError("Payer and recipient must be different people.");
    if (Number.isNaN(amount) || amount <= 0) return setError("Enter a valid amount.");
    if (!isValidCalendarDate(date)) {
      setDateInvalid(true);
      dateInput.current?.focus();
      return;
    }
    try {
      dispatch({
        type: "addSettlement",
        settlement: {
          id: uid(),
          fromId,
          toId,
          amount,
          currency,
          date,
          groupId: groupId ?? null,
          createdAt: Date.now(),
          createdBy: currentPersonId,
        },
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "This payment could not be recorded.");
      return;
    }
    onClose();
  }

  return (
    <Modal
      title="Settle up"
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-secondary" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" type="button" onClick={save} disabled={group?.status === "closed"}>
            {group && remainingDebts.length === 0 ? "Record manual payment" : "Record payment"}
          </button>
        </>
      }
    >
      {error && <div className="form-error" role="alert">{error}</div>}
      {group && (
        <div className="settle-remaining-panel">
          <div className="settle-remaining-heading">
            <strong>Remaining group balance</strong>
            <span>
              {remainingDebts.length === 0
                ? "No repayment is currently due. Recording a manual payment will change the group balances."
                : remainingDebts.length === 1
                  ? "Use the full outstanding amount."
                  : "Choose an outstanding repayment."}
            </span>
          </div>
          {remainingDebts.map((debt) => {
            const from = state.people.find((person) => person.id === debt.fromId);
            const to = state.people.find((person) => person.id === debt.toId);
            const isSelected =
              fromId === debt.fromId &&
              toId === debt.toId &&
              parseMoney(amountText) === debt.amount;
            return (
              <button
                key={`${debt.fromId}-${debt.toId}`}
                type="button"
                className={`settle-remaining-option${isSelected ? " selected" : ""}`}
                aria-pressed={isSelected}
                onClick={() => useRemainingBalance(debt)}
              >
                <span>
                  {from?.id === currentPersonId ? "You" : from?.name} →{" "}
                  {to?.id === currentPersonId ? "you" : to?.name}
                </span>
                <strong>Settle remaining {formatMoney(debt.amount, currency)}</strong>
              </button>
            );
          })}
        </div>
      )}
      <div className="field">
        <label htmlFor={`${fieldId}-from`}>Who paid</label>
        <select id={`${fieldId}-from`} value={fromId} onChange={(e) => setFromId(e.target.value)}>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${fieldId}-to`}>Who received</label>
        <select id={`${fieldId}-to`} value={toId} onChange={(e) => setToId(e.target.value)}>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${fieldId}-amount`}>Amount</label>
        <div className="amount-input">
          <span className="currency">{currency === "CAD" ? "$" : currency}</span>
          <input
            id={`${fieldId}-amount`}
            type="text"
            inputMode="decimal"
            value={amountText}
            placeholder="0.00"
            onChange={(e) => setAmountText(e.target.value)}
            autoFocus={!defaultPayment?.amount}
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${fieldId}-date`}>Date</label>
        <input
          ref={dateInput}
          id={`${fieldId}-date`}
          type="date"
          required
          value={date}
          aria-invalid={dateInvalid || undefined}
          aria-describedby={dateInvalid ? `${fieldId}-date-error` : undefined}
          onChange={(event) => {
            setDate(event.target.value);
            setDateInvalid(false);
          }}
        />
        {dateInvalid && <p className="form-error" id={`${fieldId}-date-error`} role="alert">Enter a valid payment date.</p>}
      </div>
    </Modal>
  );
}
