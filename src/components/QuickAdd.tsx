import type { ReactNode } from "react";
import type { CurrencyCode, Group, Person } from "../types";
import { CATEGORY_META, type SelectableExpenseCategory } from "../utils/categories";
import { currencyLabel } from "../utils/currency";
import { exactMoney as formatMoney } from "../utils/money";
import { Avatar } from "./Avatar";
import { CategoryIcon } from "./Icons";

/** One line to type, and everything it was understood to mean before it is saved. */
export function QuickAdd(props: {
  id: string;
  line: string;
  onLine: (line: string) => void;
  onEnter: () => void;
  /** Set when the line was typed earlier and never saved. */
  onStartOver?: () => void;
  /** null until there is a valid amount. */
  amount: number | null;
  currency: CurrencyCode;
  currencies: CurrencyCode[];
  onCurrency: (currency: CurrencyCode) => void;
  category: SelectableExpenseCategory;
  when: string;
  people: Person[];
  included: Set<string>;
  owes: Map<string, number> | null;
  me: string;
  payerId: string;
  onPayer: (personId: string) => void;
  onToggle: (personId: string) => void;
  groups: Group[];
  groupId: string;
  onGroup: (groupId: string) => void;
  hints: string[];
  onSplitEvenly?: () => void;
  /** Set when the line holds a link, which belongs with the places. */
  onPlace?: () => void;
  onAllDetails: () => void;
  /** Exchange rate and service charge. */
  money: ReactNode;
  photoButton: ReactNode;
  photo: ReactNode;
}) {
  const { id, people, included, owes, me, payerId, currency, amount } = props;
  const nameOf = (person: Person) => (person.id === me ? "You" : person.name);
  return (
    <>
      <div className="field quick-line">
        <label htmlFor={`${id}-line`}>What was it, and how much?</label>
        <input
          id={`${id}-line`}
          type="text"
          value={props.line}
          placeholder="Dinner 240, not Sam"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={300}
          onChange={(event) => props.onLine(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            props.onEnter();
          }}
          autoFocus
        />
        {props.onPlace && (
          <div className="quick-place"><p>That's a link, so it goes in Places, where everyone can see it and vote.</p><button type="button" className="btn btn-primary" onClick={props.onPlace}>Add it to Places</button></div>
        )}
        {props.onStartOver && (
          <p className="quick-kept">You didn't finish this one. <button type="button" className="link-button" onClick={props.onStartOver}>Start over</button></p>
        )}
      </div>

      <div className="quick-total">
        <span className={`quick-category activity-icon-${props.category}`}><CategoryIcon category={props.category} size={24} /></span>
        <span className="quick-what">
          <strong className={`quick-amount ${amount === null ? "quick-amount-none" : ""}`}>{amount === null ? "No amount yet" : formatMoney(amount, currency)}</strong>
          <span>{CATEGORY_META[props.category].label} · {props.when}</span>
        </span>
        <select aria-label="Currency" value={currency} onChange={(event) => props.onCurrency(event.target.value)}>
          {props.currencies.map((code) => <option key={code} value={code}>{currencyLabel(code)}</option>)}
        </select>
      </div>
      {props.money}

      <div className="field">
        <span className="field-label" id={`${id}-sharing`}>Who's sharing?</span>
        <div className="face-row" role="group" aria-labelledby={`${id}-sharing`}>
          {people.map((person) => {
            const on = included.has(person.id);
            const paid = person.id === payerId;
            return (
              <button
                key={person.id}
                type="button"
                className={`face ${on ? "on" : ""}`}
                aria-pressed={on}
                aria-label={paid ? `${nameOf(person)}, paid` : nameOf(person)}
                disabled={paid && on}
                onClick={() => props.onToggle(person.id)}
              >
                <Avatar person={person} size={40} />
                <span className="face-name">{nameOf(person)}</span>
                <span className="face-share">{on ? (owes ? formatMoney(owes.get(person.id) ?? 0, currency) : paid ? "Paid" : "In") : "Out"}</span>
              </button>
            );
          })}
        </div>
        {props.onSplitEvenly && (
          <p className="quick-hint">Split like the last cost here. <button type="button" className="link-button" onClick={props.onSplitEvenly}>Split evenly</button></p>
        )}
        <div role="status">{props.hints.map((hint) => <p className="quick-hint" key={hint}>{hint}</p>)}</div>
      </div>

      <div className="field-pair quick-where">
        <div className="field">
          <label htmlFor={`${id}-quick-payer`}>Paid by</label>
          <select id={`${id}-quick-payer`} value={payerId} onChange={(event) => props.onPayer(event.target.value)}>
            {people.map((person) => <option key={person.id} value={person.id}>{nameOf(person)}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-quick-group`}>Group</label>
          <select id={`${id}-quick-group`} value={props.groupId} onChange={(event) => props.onGroup(event.target.value)}>
            <option value="">No group</option>
            {props.groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        </div>
      </div>

      <div className="quick-more">
        {props.photoButton}
        <button type="button" className="btn btn-secondary" onClick={props.onAllDetails}>All details</button>
      </div>
      {props.photo}
    </>
  );
}
