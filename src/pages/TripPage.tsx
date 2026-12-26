import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Confetti, useAllSquare } from "../components/AllSquare";
import { Avatar } from "../components/Avatar";
import { DailyBudgetCard } from "../components/DailyBudgetCard";
import { DeferredAddExpenseModal } from "../components/DeferredAddExpenseModal";
import { DeferredMap } from "../components/DeferredMap";
import { ExpenseList } from "../components/ExpenseList";
import { GroupSettings } from "../components/GroupSettings";
import { CategoryIcon, GroupBadge, PaymentIcon } from "../components/Icons";
import { Modal } from "../components/Modal";
import { ConfirmDialog } from "../components/Dialog";
import { CashPotSection } from "../components/CashPotSection";
import { PaySheet } from "../components/PaySheet";
import { RollingMoney } from "../components/RollingMoney";
import { SettleUpModal, type SettlementPrefill } from "../components/SettleUpModal";
import { SocialThread } from "../components/SocialThread";
import { currentStay, stayDates } from "../components/StayCard";
import { TripScene } from "../components/TripScene";
import { barColor } from "../design/look";
import { SCENE_COLOR, sceneFor } from "../design/scenes";
import { paysNext } from "../cashPot";
import { pinsFor, WIDE } from "../mapPins";
import { rememberGroup } from "../quickAdd";
import { useStore } from "../store";
import { tripLink, tripView, viewsFor } from "../tripViews";
import type { Expense, Group, Settlement } from "../types";
import { buildLedger, netBalances, rawDebts, simplifyDebts } from "../utils/balances";
import { groupCurrency, isForeign, normalizedCurrency } from "../utils/currency";
import { monthDay, today, tripDates, tripMoment } from "../utils/dates";
import { formatMoney } from "../utils/money";
import { NotFoundPage } from "./NotFoundPage";

const PlacesView = lazy(() => import("./PlacesView").then((module) => ({ default: module.PlacesView })));
const RecapView = lazy(() => import("./RecapView").then((module) => ({ default: module.RecapView })));

export function TripPage() {
  const { groupId } = useParams();
  const { state } = useStore();
  const group = state.groups.find((item) => item.id === groupId);
  return group ? <Trip key={group.id} group={group} /> : <NotFoundPage />;
}

function Trip({ group }: { group: Group }) {
  const { state, currentPersonId, session } = useStore();
  const [search] = useSearchParams();
  const view = tripView(search, group);
  const [switching, setSwitching] = useState(false);
  const scene = sceneFor(group);
  const closed = group.status === "closed";
  const word = group.type === "trip" ? "trip" : "group";
  const moment = closed ? "Closed" : tripMoment(group.startDate, group.endDate);
  const dates = tripDates(group.startDate, group.endDate);

  const member = group.memberIds.includes(currentPersonId);
  useEffect(() => { if (member) rememberGroup(session.accountId, group.id); }, [group.id, member, session.accountId]);

  // The browser's own bar takes the poster's colour while a trip is open.
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute("content", SCENE_COLOR[scene]);
    return () => meta?.setAttribute("content", barColor());
  }, [scene]);

  // A tab starts at its top, or at the cost that was tapped.
  const opened = search.get("open");
  const arrived = useRef(false);
  useEffect(() => {
    const detail = opened && document.getElementById(`expense-detail-${opened}`);
    if (detail) detail.scrollIntoView({ block: "center" });
    else if (arrived.current) window.scrollTo(0, 0);
    arrived.current = true;
  }, [opened, view]);

  const expenses = useMemo(() => state.expenses.filter((item) => item.groupId === group.id), [group.id, state.expenses]);
  const settlements = useMemo(() => state.settlements.filter((item) => item.groupId === group.id), [group.id, state.settlements]);

  return (
    <main className="trip-page">
      <header className={`trip-hero ${view === "trip" ? "" : "trip-hero-small"}`} style={{ backgroundColor: SCENE_COLOR[scene] }}>
        <TripScene scene={scene} />
        <h1>
          <button type="button" className={`trip-switch ${group.name.length > 18 ? "trip-switch-long" : ""}`} aria-haspopup="dialog" onClick={() => setSwitching(true)}>
            <span>{group.name}</span>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
            <span className="sr-only">, switch to another {word}</span>
          </button>
        </h1>
        {(dates || moment) && <p>{[dates, moment].filter(Boolean).join(" · ")}</p>}
      </header>

      <nav className="trip-tabs" aria-label={`${group.name} sections`}>
        {viewsFor(group).map(({ id, label }) => (
          <Link key={id} to={tripLink(group.id, id)} aria-current={view === id ? "page" : undefined}>{label}</Link>
        ))}
      </nav>

      <div className="trip-body" key={view}>
        {closed && <p className="trip-closed">This {word} is closed, so nothing in it can change. {session.capabilities.manageAllGroups ? `Reopen it from ${word} settings if you need to.` : ""}</p>}
        {view === "trip" && <TripHome group={group} expenses={expenses} settlements={settlements} />}
        {view === "places" && <Suspense fallback={<div className="route-loading" role="status">Opening places…</div>}><PlacesView group={group} /></Suspense>}
        {view === "costs" && <>
          <h2 className="trip-title">All costs</h2>
          <ExpenseList expenses={expenses} settlements={settlements} emptyMessage="No costs yet." readOnly={closed} openFirst={opened} />
        </>}
        {view === "balances" && <Balances group={group} expenses={expenses} />}
        {view === "recap" && <Suspense fallback={<div className="route-loading" role="status">Looking back…</div>}><RecapView group={group} /></Suspense>}
        {view === "chat" && <>
          <h2 className="trip-title">Chat</h2>
          <SocialThread groupId={group.id} scope="group" scopeId={group.id} readOnly={closed} />
        </>}
      </div>

      {view !== "places" && <SideMap group={group} />}
      {switching && <SwitchGroup current={group.id} onClose={() => setSwitching(false)} />}
    </main>
  );
}

/** On a wide screen the trip's map stays beside its costs. */
function SideMap({ group }: { group: Group }) {
  const { state } = useStore();
  const navigate = useNavigate();
  const [wide, setWide] = useState(() => window.matchMedia?.(WIDE).matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.(WIDE);
    const change = () => setWide(query.matches);
    query?.addEventListener("change", change);
    return () => query?.removeEventListener("change", change);
  }, []);
  const pins = useMemo(() => pinsFor((state.tripItems ?? []).filter((item) => item.groupId === group.id)), [group.id, state.tripItems]);
  if (!wide || !pins.length) return null;
  return <aside className="trip-side"><DeferredMap pins={pins} onPin={(id) => navigate(tripLink(group.id, "places", id))} /></aside>;
}

/** Long enough to be seen after saving, short enough not to repeat on the next visit. */
const JUST_ADDED_MS = 4_000;

function TripHome({ group, expenses, settlements }: { group: Group; expenses: Expense[]; settlements: Settlement[] }) {
  const { state, peopleById, currentPersonId, session } = useStore();
  const [adding, setAdding] = useState(false);
  const currency = groupCurrency(state.defaultCurrency, group);
  const closed = group.status === "closed";
  const net = useMemo(() => netBalances(buildLedger(state, { groupId: group.id })), [group.id, state]);
  const balance = net.get(currentPersonId) ?? 0;
  const [celebrate, celebrated] = useAllSquare(group.id, [...net.values()].some((amount) => amount !== 0), expenses.length > 0);
  const spent = expenses.reduce((sum, expense) => sum + expense.amount, 0);
  const yours = expenses.reduce((sum, expense) => sum + (expense.splits.find((split) => split.personId === currentPersonId)?.owes ?? 0), 0);
  const nameOf = (id: string | undefined) => (id === currentPersonId ? "You" : peopleById.get(id ?? "")?.name ?? "Someone");

  const latest = [
    ...expenses.map((expense) => ({ id: expense.id, at: expense.createdAt, expense, settlement: undefined })),
    ...settlements.map((settlement) => ({ id: settlement.id, at: settlement.createdAt, expense: undefined, settlement })),
  ].sort((a, b) => b.at - a.at).slice(0, 5);

  return (
    <>
      <section className="trip-money" aria-label="Your balance">
        {celebrate && <Confetti onDone={celebrated} />}
        <Link to={tripLink(group.id, "balances")} className="trip-balance">
          <span>{balance > 0 ? "You are owed" : balance < 0 ? "You owe" : "Your balance"}</span>
          <strong className={balance > 0 ? "pos" : balance < 0 ? "neg" : ""}>
            {balance === 0 ? "All square" : <RollingMoney cents={Math.abs(balance)} currency={currency} />}
          </strong>
        </Link>
        <dl>
          <div><dt>Group spent</dt><dd><RollingMoney cents={spent} currency={currency} /></dd></div>
          <div><dt>Your share</dt><dd><RollingMoney cents={yours} currency={currency} /></dd></div>
        </dl>
      </section>

      <PaysNext group={group} net={net} />
      <NextUp group={group} />
      <DailyBudgetCard group={group} expenses={expenses} />

      <section aria-labelledby="latest-title">
        <div className="trip-heading">
          <h2 id="latest-title">Latest</h2>
          {latest.length > 0 && <Link to={tripLink(group.id, "costs")}>All costs</Link>}
        </div>
        {latest.length === 0 && (
          <div className="trip-empty">
            <p><strong>Nothing here yet.</strong> {closed ? "" : "Add the first cost and everyone sees their share."}</p>
            {!closed && <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>Add a cost</button>}
          </div>
        )}
        <ul className="trip-list">
          {latest.map(({ id, at, expense, settlement }) => {
            const { month, day } = monthDay((expense ?? settlement).date);
            const fresh = Date.now() - at < JUST_ADDED_MS ? "just-added" : undefined;
            if (settlement) return (
              <li key={id} className={fresh}>
                <Link to={tripLink(group.id, "costs")}>
                  <span className="activity-icon"><PaymentIcon size={22} /></span>
                  <span className="trip-what"><strong>{nameOf(settlement.fromId)} paid {settlement.toId === currentPersonId ? "you" : nameOf(settlement.toId)}</strong><small>Payment · {month} {day}</small></span>
                  <span className="trip-amount"><strong>{formatMoney(settlement.amount, normalizedCurrency(settlement.currency ?? currency))}</strong></span>
                </Link>
              </li>
            );
            const payers = expense.splits.filter((split) => split.paid > 0);
            const sharing = expense.splits.filter((split) => split.owes > 0).length;
            return (
              <li key={id} className={fresh}>
                <Link to={tripLink(group.id, "costs", id)}>
                  <span className={`activity-icon activity-icon-${expense.category}`}><CategoryIcon category={expense.category} size={22} /></span>
                  <span className="trip-what">
                    <strong>{expense.description}</strong>
                    <small>{payers.length === 1 ? nameOf(payers[0].personId) : `${payers.length} people`} paid · {sharing === 1 ? "for 1 person" : `split ${sharing} ways`} · {month} {day}</small>
                  </span>
                  <span className="trip-amount">
                    <strong>{formatMoney(expense.amount, normalizedCurrency(expense.homeCurrency ?? currency))}</strong>
                    {isForeign(expense) && expense.originalAmountMinor != null && <small>{formatMoney(expense.originalAmountMinor, normalizedCurrency(expense.originalCurrency))}</small>}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="people-title">
        <div className="trip-heading"><h2 id="people-title">{group.memberIds.length} {group.memberIds.length === 1 ? "person" : "people"}</h2></div>
        <ul className="trip-people">
          {group.memberIds.map((id) => <li key={id}><Avatar person={peopleById.get(id)} size={44} /><span>{nameOf(id)}</span></li>)}
        </ul>
      </section>

      {session.capabilities.manageAllGroups && (
        <details className="trip-settings">
          <summary>{group.type === "trip" ? "Trip" : "Group"} settings</summary>
          <GroupSettings group={group} />
        </details>
      )}
      {adding && <DeferredAddExpenseModal groupId={group.id} onClose={() => setAdding(false)} />}
    </>
  );
}

/** While people are spending together: whose turn it is, without saying how much. */
function PaysNext({ group, net }: { group: Group; net: Map<string, number> }) {
  const { peopleById, currentPersonId } = useStore();
  const day = today();
  const together = group.type !== "trip" || Boolean(group.startDate && group.endDate && group.startDate <= day && day <= group.endDate);
  const id = paysNext(net, group.memberIds);
  if (!id || !together || group.status === "closed") return null;
  return <p className="pays-next"><Avatar person={peopleById.get(id)} size={28} /><span><strong>{id === currentPersonId ? "Your turn to pay next" : `${peopleById.get(id)?.name ?? "Someone"}'s turn to pay next`}</strong><small>That evens things out without a transfer.</small></span></p>;
}

/** Where to sleep, and what this person still has to do before leaving. */
function NextUp({ group }: { group: Group }) {
  const { state, currentPersonId } = useStore();
  if (group.type !== "trip" || group.status === "closed" || (group.endDate && group.endDate < today())) return null;
  const items = (state.tripItems ?? []).filter((item) => item.groupId === group.id);
  const staying = currentStay(items, today());
  const started = Boolean(group.startDate && group.startDate <= today());
  const left = started || !group.memberIds.includes(currentPersonId) ? 0 : items.filter((item) => item.kind === "task" && !item.doneBy.includes(currentPersonId)).length;
  if (!staying && !left) return null;
  return (
    <section className="next-up" aria-label="Coming up">
      {staying && (
        <Link to={tripLink(group.id, "places")}>
          <span className="activity-icon"><CategoryIcon category="lodging" size={22} /></span>
          <span className="trip-what"><small>{staying.label}</small><strong>{staying.stay.title}</strong><small>{[stayDates(staying.stay), staying.stay.address].filter(Boolean).join(" · ")}</small></span>
        </Link>
      )}
      {left > 0 && (
        <Link to={tripLink(group.id, "places")}>
          <span className="activity-icon next-count" aria-hidden="true">{left}</span>
          <span className="trip-what"><strong>{left} {left === 1 ? "thing" : "things"} left before you go</strong><small>Your own list</small></span>
        </Link>
      )}
    </section>
  );
}

function Balances({ group, expenses }: { group: Group; expenses: Expense[] }) {
  const { state, dispatch, peopleById, currentPersonId } = useStore();
  const [settling, setSettling] = useState<SettlementPrefill | "blank" | null>(null);
  const [paying, setPaying] = useState<SettlementPrefill | null>(null);
  const [missing, setMissing] = useState<Settlement | null>(null);
  const waiting = state.settlements.filter((item) => item.groupId === group.id && item.received === false && (item.toId === currentPersonId || item.fromId === currentPersonId));
  const currency = groupCurrency(state.defaultCurrency, group);
  const closed = group.status === "closed";
  const { net, debts } = useMemo(() => {
    const ledger = buildLedger(state, { groupId: group.id });
    return { net: netBalances(ledger), debts: group.simplifyDebts ? simplifyDebts(ledger) : rawDebts(ledger) };
  }, [group, state]);
  const most = Math.max(1, ...group.memberIds.map((id) => Math.abs(net.get(id) ?? 0)));
  const nameOf = (id: string) => (id === currentPersonId ? "You" : peopleById.get(id)?.name ?? "Someone");
  const people = [...group.memberIds].sort((a, b) => (net.get(b) ?? 0) - (net.get(a) ?? 0));

  const [celebrate, celebrated] = useAllSquare(group.id, debts.length > 0, expenses.length > 0);

  return (
    <>
      <h2 className="trip-title">Who owes whom</h2>
      {!closed && waiting.length > 0 && (
        <ul className="trip-waiting" aria-label="Payments waiting for a yes">
          {waiting.map((payment) => {
            const amount = formatMoney(payment.amount, normalizedCurrency(payment.currency ?? currency));
            return payment.toId === currentPersonId ? (
              <li key={payment.id}>
                <p><strong>{nameOf(payment.fromId)} says they paid you {amount}.</strong> Did it arrive?</p>
                <button type="button" className="btn btn-primary" onClick={() => dispatch({ type: "confirmSettlement", settlementId: payment.id })}>I got it</button>
                <button type="button" className="btn btn-secondary" onClick={() => setMissing(payment)}>It didn't arrive</button>
              </li>
            ) : <li key={payment.id}><p>Waiting for {nameOf(payment.toId)} to say your {amount} arrived.</p></li>;
          })}
        </ul>
      )}
      <ul className="trip-bars">
        {people.map((id) => {
          const amount = net.get(id) ?? 0;
          const you = id === currentPersonId;
          return (
            <li key={id}>
              <Avatar person={peopleById.get(id)} size={40} />
              <div>
                <span className="trip-bar-label">
                  <strong>{nameOf(id)}</strong>
                  <span className={amount > 0 ? "pos" : amount < 0 ? "neg" : ""}>
                    {amount === 0 ? "settled" : `${amount > 0 ? (you ? "get back" : "gets back") : you ? "owe" : "owes"} ${formatMoney(Math.abs(amount), currency)}`}
                  </span>
                </span>
                <span className={`trip-bar ${amount > 0 ? "pos" : amount < 0 ? "neg" : ""}`} style={{ clipPath: `inset(0 ${amount === 0 ? 100 : 97 - (97 * Math.abs(amount)) / most}% 0 0 round 9px)` }} aria-hidden="true" />
              </div>
            </li>
          );
        })}
      </ul>

      <div className="trip-heading"><h2>{group.simplifyDebts ? "Fewest payments" : "Payments to make"}</h2></div>
      {debts.length === 0 && (
        <div className="trip-square" role="status">
          {celebrate && <Confetti onDone={celebrated} />}
          <strong>All square</strong>
          <span>{expenses.length ? "Nobody owes anybody anything." : "Balances appear once there is a cost."}</span>
        </div>
      )}
      <ul className="trip-payments">
        {debts.map((debt) => {
          const from = nameOf(debt.fromId);
          const to = debt.toId === currentPersonId ? "you" : nameOf(debt.toId);
          return (
            <li key={`${debt.fromId}-${debt.toId}`}>
              <Avatar person={peopleById.get(debt.fromId)} size={40} />
              <span className="trip-what"><strong>{from} {from === "You" ? "pay" : "pays"} {to}</strong><small>{formatMoney(debt.amount, currency)}</small></span>
              {!closed && <button type="button" className="btn btn-secondary" aria-label={`Record payment from ${from === "You" ? "you" : from} to ${to}`} onClick={() => (debt.fromId === currentPersonId ? setPaying(debt) : setSettling(debt))}>{debt.fromId === currentPersonId ? "Pay" : "Mark paid"}</button>}
            </li>
          );
        })}
      </ul>
      {!closed && expenses.length > 0 && <button type="button" className="btn btn-secondary trip-other-payment" onClick={() => setSettling("blank")}>Record another payment</button>}

      {group.type === "trip" && <CashPotSection group={group} />}
      <div className="trip-heading"><h2>Each person's share</h2></div>
      <ul className="trip-shares">
        {group.memberIds.map((id) => (
          <li key={id}><Avatar person={peopleById.get(id)} size={28} /><span>{nameOf(id)}</span><strong>{formatMoney(expenses.reduce((sum, expense) => sum + (expense.splits.find((split) => split.personId === id)?.owes ?? 0), 0), currency)}</strong></li>
        ))}
      </ul>
      {paying && <PaySheet group={group} debt={paying} currency={currency} onOther={() => { setSettling(paying); setPaying(null); }} onClose={() => setPaying(null)} />}
      {missing && (
        <ConfirmDialog
          title="Remove this payment?"
          description={`${nameOf(missing.fromId)} will owe you ${formatMoney(missing.amount, normalizedCurrency(missing.currency ?? currency))} again. It's worth asking them first.`}
          confirmLabel="Remove payment"
          tone="danger"
          onCancel={() => setMissing(null)}
          onConfirm={() => { dispatch({ type: "deleteSettlement", settlementId: missing.id }); setMissing(null); }}
        />
      )}
      {settling && <SettleUpModal groupId={group.id} prefill={settling === "blank" ? undefined : settling} onClose={() => setSettling(null)} />}
    </>
  );
}

function SwitchGroup({ current, onClose }: { current: string; onClose: () => void }) {
  const { state } = useStore();
  const groups = [...state.groups].sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed") || b.createdAt - a.createdAt);
  return (
    <Modal title="Trips and groups" variant="sheet" onClose={onClose}>
      <div className="mobile-more-sheet">
        {groups.map((group) => (
          <Link key={group.id} to={tripLink(group.id)} onClick={onClose} aria-current={group.id === current ? "true" : undefined}>
            <GroupBadge type={group.type} name={group.name} icon={group.icon} size={36} />
            <span className="trip-what"><strong>{group.name}</strong><small>{group.status === "closed" ? "Closed" : tripMoment(group.startDate, group.endDate) || `${group.memberIds.length} people`}</small></span>
            {group.id === current && <span aria-hidden="true">✓</span>}
          </Link>
        ))}
        <Link to="/groups" onClick={onClose}>See all groups</Link>
      </div>
    </Modal>
  );
}
