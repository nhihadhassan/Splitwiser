import { useId, useState } from "react";
import { cashPots } from "../cashPot";
import { uid, useStore } from "../store";
import type { Group } from "../types";
import { centsToInput, formatMoney, parseMoney } from "../utils/money";
import { ENTRY_CURRENCIES, currencyLabel, groupCurrency, normalizedCurrency } from "../utils/currency";
import { monthDay, today } from "../utils/dates";
import { Modal } from "./Modal";

/** Cash one person took out for everyone. Nobody owes anything until it is spent. */
export function CashPotSection({ group }: { group: Group }) {
  const { state, dispatch, peopleById, currentPersonId } = useStore();
  const id = useId();
  const home = groupCurrency(state.defaultCurrency, group);
  const [adding, setAdding] = useState(false);
  const [amount, setAmount] = useState("");
  const pots = cashPots(state, group.id);
  const [currency, setCurrency] = useState<string>(pots[0]?.currency ?? (/\b(?:brazil|brasil|rio)\b/i.test(group.name) ? "BRL" : home));
  const [error, setError] = useState("");
  const taken = (state.tripItems ?? []).filter((item) => item.groupId === group.id && item.kind === "cash");
  const canAdd = group.status !== "closed" && group.memberIds.includes(currentPersonId);
  const nameOf = (person: string) => (person === currentPersonId ? "You" : peopleById.get(person)?.name ?? "Someone");

  function save() {
    const minor = parseMoney(amount);
    if (!Number.isSafeInteger(minor) || minor <= 0) return setError("Enter how much you took out.");
    try {
      dispatch({ type: "addTripItems", items: [{ id: uid(), groupId: group.id, kind: "cash", title: "Cash for everyone", date: today(), priceMinor: minor, currency: normalizedCurrency(currency), votes: [], doneBy: [], createdBy: currentPersonId, createdAt: Date.now() }] });
    } catch (reason) {
      return setError(reason instanceof Error ? reason.message : "This could not be saved.");
    }
    setAdding(false);
    setAmount("");
  }

  return (
    <section className="cash-pot" aria-labelledby={`${id}-title`}>
      <div className="trip-heading"><h2 id={`${id}-title`}>Cash pot</h2></div>
      {pots.length === 0 && <p className="places-hint">Took out cash for the group? Put it here, then choose “Cash pot” when you pay with it.</p>}
      {pots.map((pot) => (
        <div key={pot.currency} className="cash-pot-card">
          <p><strong>{formatMoney(Math.max(0, pot.left), pot.currency)}</strong> left of {formatMoney(pot.put, pot.currency)}</p>
          {pot.left < 0 && <p>{formatMoney(-pot.left, pot.currency)} more was spent than was put in. Someone may have added their own cash.</p>}
          {pot.holders.filter((holder) => holder.left > 0).length > 1 && <p className="field-help">{pot.holders.filter((holder) => holder.left > 0).map((holder) => `${nameOf(holder.personId)}: ${formatMoney(holder.left, pot.currency)}`).join(" · ")}</p>}
        </div>
      ))}
      {taken.length > 0 && (
        <details>
          <summary>Cash taken out</summary>
          <ul className="cash-taken">
            {taken.map((item) => (
              <li key={item.id}>
                <span>{nameOf(item.createdBy)} · {Object.values(monthDay(item.date ?? today())).join(" ")}</span>
                <strong>{formatMoney(item.priceMinor!, normalizedCurrency(item.currency))}</strong>
                {canAdd && item.createdBy === currentPersonId && <button type="button" className="btn btn-secondary" onClick={() => dispatch({ type: "deleteTripItem", itemId: item.id })}>Remove</button>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {canAdd && <button type="button" className="btn btn-secondary trip-other-payment" onClick={() => { setError(""); setAdding(true); }}>Add cash I took out</button>}
      {adding && (
        <Modal title="Cash for everyone" variant="sheet" onClose={() => setAdding(false)} footer={<><button type="button" className="btn btn-secondary" onClick={() => setAdding(false)}>Cancel</button><button type="button" className="btn btn-primary" onClick={save}>Add</button></>}>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="field">
            <label htmlFor={`${id}-amount`}>How much did you take out?</label>
            <div className="amount-input">
              <select className="currency" aria-label="Currency" value={currency} onChange={(event) => setCurrency(event.target.value)}>{[...new Set([home, ...ENTRY_CURRENCIES])].map((code) => <option key={code} value={code}>{currencyLabel(code)}</option>)}</select>
              <input id={`${id}-amount`} type="text" inputMode="decimal" placeholder={centsToInput(50_000)} value={amount} onChange={(event) => setAmount(event.target.value)} />
            </div>
          </div>
          <p className="field-help">It stays your money. Nobody owes you anything until it's spent, and then only for what they shared.</p>
        </Modal>
      )}
    </section>
  );
}
