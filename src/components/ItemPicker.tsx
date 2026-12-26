import { useId, useState } from "react";
import { useStore } from "../store";
import type { Expense } from "../types";
import { normalizedCurrency } from "../utils/currency";
import { formatMoney } from "../utils/money";

/** Everyone ticks what they had, on their own phone. Saved together, so a long bill is one change. */
export function ItemPicker({ expense, readOnly }: { expense: Expense; readOnly: boolean }) {
  const { dispatch, currentPersonId, peopleById } = useStore();
  const id = useId();
  const [changed, setChanged] = useState<Record<string, boolean>>({});
  const picks = expense.picks ?? [];
  const currency = normalizedCurrency(expense.originalCurrency ?? expense.homeCurrency);
  const canPick = !readOnly && expense.splits.some((split) => split.personId === currentPersonId);
  const isOn = (pick: (typeof picks)[number]) => changed[pick.id] ?? pick.by.includes(currentPersonId);
  const waiting = picks.filter((pick) => isOn(pick) !== pick.by.includes(currentPersonId));
  const open = picks.filter((pick) => pick.by.length === 0).length;

  function save() {
    dispatch({ type: "pickItems", expenseId: expense.id, picks: waiting.map((pick) => ({ id: pick.id, on: isOn(pick) })) });
    setChanged({});
  }

  return (
    <section className="item-picker" aria-labelledby={id}>
      <h3 id={id}>{canPick ? "What did you have?" : "Who had what"}</h3>
      <ul>
        {picks.map((pick) => {
          const others = pick.by.filter((person) => person !== currentPersonId).map((person) => peopleById.get(person)?.name ?? "Someone");
          return (
            <li key={pick.id}>
              <label>
                {canPick && <input type="checkbox" checked={isOn(pick)} onChange={(event) => setChanged({ ...changed, [pick.id]: event.target.checked })} />}
                <span><strong>{pick.label}</strong><small>{[...(isOn(pick) && !canPick ? ["You"] : []), ...others].join(", ") || (isOn(pick) ? "Only you so far" : "Nobody yet, so everyone shares it")}</small></span>
                <span>{formatMoney(pick.minor, currency)}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {canPick && <button type="button" className="btn btn-primary" disabled={waiting.length === 0} onClick={save}>Save my items</button>}
      <p className="field-help">{open ? `${open} ${open === 1 ? "item is" : "items are"} still shared by everyone. ` : ""}Tax, service and discounts follow what each person had.</p>
    </section>
  );
}
