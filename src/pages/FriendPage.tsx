import { useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { useStore } from "../store";
import { buildLedgersByCurrency, pairBalance } from "../utils/balances";
import { formatMoney } from "../utils/money";
import { Avatar } from "../components/Avatar";
import { ExpenseList } from "../components/ExpenseList";
import { DeferredAddExpenseModal, preloadAddExpenseModal } from "../components/DeferredAddExpenseModal";
import { SettleUpModal, type SettlementPrefill } from "../components/SettleUpModal";
import { NotFoundPage } from "./NotFoundPage";
import type { CurrencyCode } from "../types";

export function FriendPage() {
  const { friendId } = useParams();
  const { state, peopleById, currentPersonId } = useStore();
  const [addingExpense, setAddingExpense] = useState(false);
  const [settling, setSettling] = useState<SettlementPrefill | null>(null);

  const friend = friendId ? peopleById.get(friendId) : undefined;

  const balances = useMemo(() => Array.from(buildLedgersByCurrency(state), ([currency, ledger]) => ({
    currency,
    balance: friendId ? -pairBalance(ledger, currentPersonId, friendId) : 0,
  })).filter(({ balance }) => balance !== 0), [currentPersonId, state, friendId]);

  if (!friend || friend.id === currentPersonId) return <NotFoundPage />;
  const personId = friend.id;

  function openSettlement(balance = 0, currency?: CurrencyCode) {
    setSettling({
      fromId: balance > 0 ? personId : currentPersonId,
      toId: balance > 0 ? currentPersonId : personId,
      amount: Math.abs(balance),
      currency,
    });
  }

  const expenses = state.expenses.filter(
    (e) =>
      e.splits.some((s) => s.personId === currentPersonId) &&
      e.splits.some((s) => s.personId === friend.id),
  );
  const settlements = state.settlements.filter(
    (s) =>
      (s.fromId === currentPersonId && s.toId === friend.id) || (s.fromId === friend.id && s.toId === currentPersonId),
  );

  const sharedGroups = state.groups.filter(
    (g) => g.memberIds.includes(currentPersonId) && g.memberIds.includes(friend.id),
  );

  return (
    <>
      <main className="pane">
        <div className="pane-header">
          <h1>
            <Avatar person={friend} size={34} /> {friend.name}
          </h1>
          <button
            className="btn btn-primary"
            type="button"
            onPointerEnter={preloadAddExpenseModal}
            onFocus={preloadAddExpenseModal}
            onPointerDown={preloadAddExpenseModal}
            onClick={() => setAddingExpense(true)}
          >
            Add expense
          </button>
          {balances.length <= 1 && <button className="btn btn-secondary" type="button" onClick={() => openSettlement(balances[0]?.balance, balances[0]?.currency)}>
            Settle
          </button>}
        </div>

        <div className="balance-strip" style={{ gridTemplateColumns: "1fr" }}>
          <div className="cell">
            <div className="label">Balance</div>
            {balances.length === 0 && <div className="value zero">You are all settled up</div>}
            {balances.map(({ currency, balance }) => (
              <div className="friend-currency-balance" key={currency}>
                <div className={`value ${balance > 0 ? "pos" : "neg"}`}>
                  {balance > 0
                    ? `${friend.name} owes you ${formatMoney(balance, currency)}`
                    : `You owe ${friend.name} ${formatMoney(-balance, currency)}`}
                </div>
                {balances.length > 1 && (
                  <button className="btn btn-secondary" type="button" onClick={() => openSettlement(balance, currency)}>Settle {currency}</button>
                )}
              </div>
            ))}
          </div>
        </div>

        <ExpenseList
          expenses={expenses}
          settlements={settlements}
          emptyMessage={`No shared expenses with ${friend.name} yet.`}
        />
      </main>

      <aside className="rail">
        <div className="rail-card">
          <h2>About</h2>
          <div className="friend-about-copy">
            {friend.email && <div>✉️ {friend.email}</div>}
            <div>
              👥 {sharedGroups.length === 0 ? "No shared groups" : "Groups together:"}
            </div>
            {sharedGroups.map((g) => (
              <div key={g.id} style={{ paddingLeft: 18 }}>
                {g.name}
              </div>
            ))}
          </div>
        </div>
      </aside>

      {addingExpense && (
        <DeferredAddExpenseModal friendId={friend.id} onClose={() => setAddingExpense(false)} />
      )}
      {settling && (
        <SettleUpModal
          prefill={settling}
          onClose={() => setSettling(null)}
        />
      )}
    </>
  );
}
