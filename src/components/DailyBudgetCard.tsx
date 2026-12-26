import { useId, useState, type FormEvent } from "react";
import { BUDGET_PARTS, budgetTotal, isBrazil, RIO_DAY, spentOn, tripDayCount } from "../dailyBudget";
import { NO_CHANGE_ID } from "../domain";
import { useRate } from "../fx";
import { useStore } from "../store";
import type { DailyBudget, Expense, Group } from "../types";
import { convertMinor, currencyLabel, ENTRY_CURRENCIES, groupCurrency } from "../utils/currency";
import { today } from "../utils/dates";
import { centsToInput, exactMoney, formatMoney, parseMoney } from "../utils/money";
import { Modal } from "./Modal";

/** The least to plan on each day, and how today compares. */
export function DailyBudgetCard({ group, expenses }: { group: Group; expenses: Expense[] }) {
  const { state, currentPersonId, session } = useStore();
  const [editing, setEditing] = useState(false);
  const home = groupCurrency(state.defaultCurrency, group);
  const budget = group.dailyBudget;
  const total = budgetTotal(budget);
  const foreign = Boolean(budget && total && budget.currency !== home);
  const rate = useRate(budget?.currency ?? home, home, today(), foreign);
  if (group.type !== "trip" || group.status === "closed" || (group.endDate && group.endDate < today())) return null;

  const canEdit = session.capabilities.manageAllGroups;
  if (!budget || !total) {
    if (!canEdit) return null;
    return (
      <section className="day-budget" aria-label="Daily budget">
        <p><strong>What should a day cost?</strong> Set the least each person should plan on.</p>
        <button type="button" className="btn btn-secondary" onClick={() => setEditing(true)}>Set a daily budget</button>
        {editing && <DailyBudgetForm group={group} onClose={() => setEditing(false)} />}
      </section>
    );
  }

  const inHome = !foreign ? total : "fx" in rate ? convertMinor(total, rate.fx) : undefined;
  const days = tripDayCount(group);
  const now = today();
  const during = Boolean(group.startDate && group.startDate <= now) && group.memberIds.includes(currentPersonId);
  const spent = during ? spentOn(now, expenses, currentPersonId) : 0;
  const left = inHome === undefined ? undefined : inHome - spent;

  return (
    <section className="day-budget" aria-label="Daily budget">
      <div className="day-budget-head">
        <p>
          <small>Plan on at least</small>
          <strong className="day-budget-total">{formatMoney(total, budget.currency)}</strong>
          <small>a day each{foreign && inHome !== undefined && `, about ${formatMoney(inHome, home)}`}</small>
        </p>
        {canEdit && <button type="button" className="link-button" onClick={() => setEditing(true)}>Change<span className="sr-only"> the daily budget</span></button>}
      </div>
      {during && left !== undefined && (
        <>
          <progress max={inHome} value={Math.min(Math.max(spent, 0), inHome!)} aria-label="Spent today" />
          <p>Your share today is {formatMoney(spent, home)}. {left >= 0 ? `${formatMoney(left, home)} left of the plan.` : `That is ${formatMoney(-left, home)} over the plan.`}</p>
        </>
      )}
      <ul>
        {budget.amounts.map(({ category, amountMinor }) => <li key={category}><span>{BUDGET_PARTS.find((part) => part.id === category)?.label ?? "Other"}</span><span>{formatMoney(amountMinor, budget.currency)}</span></li>)}
      </ul>
      {days > 0 && <p>{days} {days === 1 ? "day" : "days"}: {formatMoney(total * days, budget.currency)} each{foreign && inHome !== undefined && `, about ${formatMoney(convertMinor(total * days, (rate as { fx: { rate: string } }).fx), home)}`}. Flights and stays are extra.</p>}
      {editing && <DailyBudgetForm group={group} onClose={() => setEditing(false)} />}
    </section>
  );
}

function DailyBudgetForm({ group, onClose }: { group: Group; onClose: () => void }) {
  const { state, dispatch } = useStore();
  const id = useId();
  const home = groupCurrency(state.defaultCurrency, group);
  const brazil = isBrazil(group.name);
  const [currency, setCurrency] = useState(group.dailyBudget?.currency ?? (brazil ? "BRL" : home));
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries((group.dailyBudget?.amounts ?? []).map(({ category, amountMinor }) => [category, centsToInput(amountMinor)])));
  // The version these fields were filled from, even if a refresh arrives while this is open.
  const [openedOn] = useState(group);
  const [error, setError] = useState("");
  const currencies = [...new Set([currency, home, ...ENTRY_CURRENCIES])];
  const cents = BUDGET_PARTS.map(({ id: category }) => ({ category, amountMinor: typed[category]?.trim() ? parseMoney(typed[category]) : 0 }));
  const clear = cents.every(({ amountMinor }) => Number.isSafeInteger(amountMinor));

  function save(event: FormEvent) {
    event.preventDefault();
    if (!clear) return setError("Enter each amount as a number, like 45.90.");
    const dailyBudget: DailyBudget = { currency, amounts: cents.filter(({ amountMinor }) => amountMinor > 0) };
    try {
      dispatch({ type: "updateGroup", group: { ...openedOn, dailyBudget, lastChangeId: openedOn.lastChangeId ?? NO_CHANGE_ID } });
    } catch (reason) {
      return setError(reason instanceof Error ? reason.message : "This could not be saved.");
    }
    onClose();
  }

  return (
    <Modal
      title="Daily budget"
      variant="sheet"
      closeOnBackdrop={false}
      onClose={onClose}
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button type="submit" form={id} className="btn btn-primary">Save</button></>}
    >
      <form id={id} className="day-budget-form" onSubmit={save}>
        <p className="quick-hint">The least one person should plan on for one day. Leave out flights and stays. Everyone in {group.name} sees this.</p>
        {brazil && (
          <div className="day-budget-start">
            <button type="button" className="btn btn-secondary" onClick={() => { setCurrency("BRL"); setTyped((now) => ({ ...now, ...Object.fromEntries(Object.entries(RIO_DAY).map(([part, amount]) => [part, centsToInput(amount)])) })); }}>Start from Rio prices</button>
            <p className="quick-hint">Two simple meals and a coffee, two metro rides, water and a beer. Prices from December 2026.</p>
          </div>
        )}
        <div className="field">
          <label htmlFor={`${id}-currency`}>Currency</label>
          <select id={`${id}-currency`} value={currency} onChange={(event) => setCurrency(event.target.value)}>{currencies.map((code) => <option key={code} value={code}>{currencyLabel(code)}</option>)}</select>
        </div>
        {BUDGET_PARTS.map(({ id: part, label }) => (
          <div className="field day-budget-row" key={part}>
            <label htmlFor={`${id}-${part}`}>{label}</label>
            <input id={`${id}-${part}`} type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={typed[part] ?? ""} onChange={(event) => setTyped((now) => ({ ...now, [part]: event.target.value }))} />
          </div>
        ))}
        <p className="day-budget-sum" role="status">{clear ? `${exactMoney(cents.reduce((sum, { amountMinor }) => sum + amountMinor, 0), currency)} a day each` : "Check the amounts"}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}
