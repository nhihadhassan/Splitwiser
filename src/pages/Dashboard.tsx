import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useSearchParams } from "react-router-dom";
import { useStore } from "../store";
import { balancesWith, buildLedger, buildLedgersByCurrency, netBalances } from "../utils/balances";
import { expenseCurrency, groupCurrency } from "../utils/currency";
import { formatMoney } from "../utils/money";
import { Avatar } from "../components/Avatar";
import { relativeTime } from "../utils/dates";
import { CategoryIcon, GroupBadge, NavIcon } from "../components/Icons";
import { SettleUpModal, type SettlementPrefill } from "../components/SettleUpModal";
import { loadSocial } from "../social";
import { periodMeta } from "../reconciliation";

export function Dashboard() {
  const { state, peopleById, currentPersonId, session, getToken } = useStore();
  const [searchParams, setSearchParams] = useSearchParams();
  const [settling, setSettling] = useState<SettlementPrefill | null>(null);
  const [unreadSocial, setUnreadSocial] = useState<number | null>(null);

  useEffect(() => {
    if (searchParams.get("settle") === "1") setSettling({ fromId: currentPersonId, toId: "", amount: 0 });
  }, [currentPersonId, searchParams]);

  function closeSettlement() {
    setSettling(null);
    if (searchParams.has("settle")) {
      const next = new URLSearchParams(searchParams);
      next.delete("settle");
      setSearchParams(next, { replace: true });
    }
  }

  const balances = useMemo(() => Array.from(buildLedgersByCurrency(state), ([currency, ledger]) => ({
    currency,
    people: Array.from(balancesWith(ledger, currentPersonId), ([id, value]) => ({ id, value }))
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value)),
  })).filter(({ people }) => people.length > 0), [currentPersonId, state]);
  const summaries = balances.length ? balances : [{ currency: groupCurrency(state.defaultCurrency), people: [] }];
  const openBalances = balances.flatMap(({ currency, people }) => people.map((person) => ({ ...person, currency })));
  const recentExpenses = [...state.expenses]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 4);
  const myGroups = state.groups
    .filter((group) => group.memberIds.includes(currentPersonId))
    .map((group) => {
      const expenseCount = state.expenses.filter(
        (expense) => expense.groupId === group.id,
      ).length;
      const myBalance =
        netBalances(buildLedger(state, { groupId: group.id })).get(currentPersonId) ?? 0;
      return { group, expenseCount, myBalance };
    });
  useEffect(() => {
    if (!getToken) {
      setUnreadSocial(null);
      return;
    }
    let active = true;
    const refresh = async () => {
      if (!navigator.onLine || document.visibilityState !== "visible") return;
      const results = await Promise.allSettled(myGroups.map(({ group }) => loadSocial(getToken, group.id)));
      if (active) setUnreadSocial(results.reduce((sum, result) => sum + (result.status === "fulfilled" ? result.value.unread : 0), 0));
    };
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => { active = false; window.removeEventListener("focus", onFocus); };
  }, [getToken, myGroups.map(({ group }) => group.id).join("|")]);
  const ongoingReconciliations = (state.reconciliation.workspace?.periods ?? []).map((period) => {
    const pending = state.reconciliation.workspace?.transactions.filter((item) => item.tripId === period.tripId && (item.status === "unmatched" || item.status === "suggested" || item.status === "exception")).length ?? 0;
    const name = state.reconciliation.workspace
      ? periodMeta(period, state.groups, state.reconciliation.workspace.transactions).name
      : period.tripId;
    return { key: period.tripId, name, pending };
  }).filter((trip) => trip.pending > 0);
  const pendingReconciliationItems = ongoingReconciliations.reduce(
    (sum, trip) => sum + trip.pending,
    0,
  );

  return (
    <main className="pane pane-wide overview-page">
      <div className="pane-header hero-header">
        <h1>Overview</h1>
      </div>

      <section
        className="overview-balances"
        aria-labelledby="overview-balances-title"
      >
        <div className="overview-section-heading">
          <h2 id="overview-balances-title">Balances</h2>
          <Link to="/settlements">Settlements</Link>
        </div>

        {summaries.map(({ currency, people }) => {
          const owed = people.reduce((sum, { value }) => sum + Math.max(value, 0), 0);
          const owing = people.reduce((sum, { value }) => sum + Math.max(-value, 0), 0);
          const overall = owed - owing;
          return (
            <div className="overview-totals" key={currency}>
              <div className="overview-total-primary">
                <span>{summaries.length > 1 ? `${currency} balance` : "Overall balance"}</span>
                <strong className={overall > 0 ? "pos" : overall < 0 ? "neg" : "zero"}>
                  {overall > 0 && "+"}{formatMoney(overall, currency)}
                </strong>
              </div>
              <div>
                <span>You are owed</span>
                <strong className={owed > 0 ? "pos" : "zero"}>{formatMoney(owed, currency)}</strong>
              </div>
              <div>
                <span>You owe</span>
                <strong className={owing > 0 ? "neg" : "zero"}>{formatMoney(owing, currency)}</strong>
              </div>
            </div>
          );
        })}
      </section>

      <div className="overview-columns">
        <section
          className="overview-section"
          aria-labelledby="recent-expenses-title"
        >
          <div className="overview-section-heading">
            <h2 id="recent-expenses-title">Recent changes</h2>
            <Link to="/activity">Activity{unreadSocial ? ` · ${unreadSocial} unread` : ""}</Link>
          </div>
          <div className="overview-list">
            {recentExpenses.map((expense) => {
              const payers = expense.splits.filter((split) => split.paid > 0);
              const payerLabel = payers.length === 1
                ? payers[0].personId === currentPersonId ? "You" : peopleById.get(payers[0].personId)?.name ?? "A member"
                : `${payers.length} people`;
              return (
                <div className="feed-line" key={expense.id}>
                  <span
                    className={`activity-icon activity-icon-${expense.category}`}
                  >
                    <CategoryIcon category={expense.category} size={20} />
                  </span>
                  <div>
                    <strong>{expense.description}</strong>
                    <span>
                      {payerLabel} paid,{" "}
                      {relativeTime(expense.createdAt)}
                    </span>
                  </div>
                  <strong>{formatMoney(expense.amount, expenseCurrency(state, expense))}</strong>
                </div>
              );
            })}
            {recentExpenses.length === 0 && (
              <div className="empty-inline">No expenses yet.</div>
            )}
          </div>
        </section>

        <section
          className="overview-section"
          aria-labelledby="open-balances-title"
        >
          <div className="overview-section-heading">
            <h2 id="open-balances-title">Open balances</h2>
          </div>
          <div className="overview-list">
            {openBalances.length === 0 && (
              <div className="empty-inline">Everyone is settled.</div>
            )}
            {openBalances.map(({ id, value, currency }) => {
              const person = peopleById.get(id);
              const owedToMe = value > 0;
              return (
                <div key={`${id}-${currency}`} className="person-row">
                  <Avatar person={person} size={32} />
                  <Link to={`/friends/${id}`} className="name">
                    {person?.name}
                    <small>{owedToMe ? "Owes you" : "You owe"}</small>
                  </Link>
                  <span className={`detail ${owedToMe ? "pos" : "neg"}`}>
                    {formatMoney(Math.abs(value), currency)}
                  </span>
                  <button className="btn btn-secondary settle-inline" type="button" onClick={() => setSettling({
                    fromId: owedToMe ? id : currentPersonId,
                    toId: owedToMe ? currentPersonId : id,
                    amount: Math.abs(value),
                    currency,
                  })}>Settle</button>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      <div className="overview-columns overview-secondary">
        <section
          className="overview-section"
          aria-labelledby="overview-groups-title"
        >
          <div className="overview-section-heading">
            <h2 id="overview-groups-title">Your groups</h2>
            <Link to="/groups">All groups</Link>
          </div>
          <div className="overview-list">
            {myGroups.map(({ group, expenseCount, myBalance }) => (
              <Link
                key={group.id}
                to={`/groups/${group.id}`}
                className="person-row overview-group-row"
              >
                <GroupBadge type={group.type} name={group.name} icon={group.icon} size={34} />
                <span className="name">
                  {group.name}
                  <small>
                    {group.memberIds.length} members, {expenseCount} expenses
                  </small>
                </span>
                <span
                  className={`detail ${
                    myBalance > 0 ? "pos" : myBalance < 0 ? "neg" : "zero"
                  }`}
                >
                  {myBalance === 0
                    ? "Settled"
                    : `${myBalance > 0 ? "+" : ""}${formatMoney(myBalance, groupCurrency(state.defaultCurrency, group))}`}
                </span>
              </Link>
            ))}
            {myGroups.length === 0 && (
              <div className="empty-inline">You are not in any groups yet.</div>
            )}
          </div>
        </section>

        {session.capabilities.reconcile && <section
          className="overview-section"
          aria-labelledby="overview-reconciliations-title"
        >
          <div className="overview-section-heading">
            <h2 id="overview-reconciliations-title">Reconciliation</h2>
            <Link to="/reconciliation">Review</Link>
          </div>
          {ongoingReconciliations.length > 0 ? (
            <Link
              to="/reconciliation"
              className="overview-reconciliation-row"
            >
              <span className="activity-icon" aria-hidden="true">
                <NavIcon type="reconciliation" />
              </span>
              <span className="name">
                {ongoingReconciliations.map((trip) => trip.name).join(" and ")}
                <small>
                  {pendingReconciliationItems}{" "}
                  {pendingReconciliationItems === 1 ? "charge needs" : "charges need"} a
                  decision
                </small>
              </span>
              <span className="status-chip owed">In progress</span>
            </Link>
          ) : (
            <div className="empty-inline">All reconciliations are up to date.</div>
          )}
        </section>}
      </div>
      {settling && <SettleUpModal prefill={settling.toId ? settling : undefined} onClose={closeSettlement} />}
    </main>
  );
}
