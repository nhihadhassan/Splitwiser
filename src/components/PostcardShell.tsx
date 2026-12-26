import { useAuth, useClerk } from "@clerk/react";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { hideAmounts, useAmountsHidden } from "../hiddenAmounts";
import { savedAreas } from "../mapArea";
import { homeGroup } from "../quickAdd";
import { tripIsOver } from "../recap";
import { isOldAddress } from "../site";
import { useStore } from "../store";
import { tripLink, tripView, type TripView } from "../tripViews";
import { AppLockModal } from "./AppLock";
import { Avatar } from "./Avatar";
import { preloadAddExpenseModal } from "./DeferredAddExpenseModal";
import { NavIcon, SignOutIcon } from "./Icons";
import { GoogleReadingModal } from "./GoogleReadingModal";
import { keepMapCode } from "./DeferredMap";
import { canInstall } from "./InstallModal";
import { LostPhoneModal } from "./LostPhoneModal";
import { Modal } from "./Modal";
import { NotificationsModal } from "./NotificationsModal";
import { PayPalModal } from "./PayPalModal";

const TAB_ART: Record<TripView, string> = {
  trip: "M4 8h16v11H4zM9 8V5h6v3M8 8v11M16 8v11",
  places: "M12 21c-5-6-7-8.5-7-12a7 7 0 0 1 14 0c0 3.5-2 6-7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  costs: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6",
  balances: "M12 4v16M8 20h8M5 7h14M5 7l-3 7h6zM19 7l-3 7h6z",
  chat: "M4 5h16v11H10l-4 4v-4H4z",
  recap: "M7 4h10v16H7zM4 7v10M20 7v10",
};

/** The tabs follow the open trip, or the one the app starts on. */
export function PostcardNav({ openGroupId, unread, onAdd }: { openGroupId?: string; unread: Record<string, number>; onAdd: () => void }) {
  const { state, currentPersonId, session } = useStore();
  const [search] = useSearchParams();
  const group = state.groups.find((item) => item.id === openGroupId) ?? homeGroup(state, currentPersonId, session.accountId);
  const current = group && group.id === openGroupId ? tripView(search, group) : null;

  // Fetched once things settle, so the add sheet still opens if the internet goes.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      preloadAddExpenseModal();
      if (navigator.onLine && Object.keys(savedAreas()).length) void keepMapCode().catch(() => undefined);
    }, 2_000);
    return () => window.clearTimeout(timer);
  }, []);
  const waiting = group ? unread[group.id] ?? 0 : 0;
  const trip = group?.type === "trip";
  const tab = (view: TripView, label: string) => (
    // A trip's costs have no tab of their own on a phone: they open from its first page.
    <Link to={group ? tripLink(group.id, view) : "/"} aria-current={current === view ? "page" : (trip && view === "trip" && current === "costs") || (view === "recap" && current === "chat") ? "true" : undefined}>
      <span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={TAB_ART[view]} /></svg>
        {(view === "chat" || view === "recap") && waiting > 0 && <b className="unread-badge">{waiting}<span className="sr-only"> unread</span></b>}
      </span>
      {label}
    </Link>
  );
  return (
    <nav className="mobile-nav" aria-label="Primary navigation">
      {group ? <>{tab("trip", trip ? "Trip" : "Home")}{trip ? tab("places", "Places") : tab("costs", "Costs")}</> : <>
        <Link to="/"><span><NavIcon type="overview" /></span>Home</Link>
        <Link to="/groups"><span><NavIcon type="groups" /></span>Groups</Link>
      </>}
      <button
        className="mobile-add"
        type="button"
        onPointerEnter={preloadAddExpenseModal}
        onFocus={preloadAddExpenseModal}
        onPointerDown={preloadAddExpenseModal}
        onClick={onAdd}
        aria-label="Add expense"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      </button>
      {group ? <>{tab("balances", "Balances")}{group && tripIsOver(group) ? tab("recap", "Recap") : tab("chat", "Chat")}</> : <>
        <Link to="/activity"><span><NavIcon type="activity" /></span>Activity</Link>
        <Link to="/?view=all&settle=1"><span><NavIcon type="settlements" /></span>Settle</Link>
      </>}
    </nav>
  );
}

/** One tap, for a phone held out on a busy street. */
export function HideAmounts() {
  const hidden = useAmountsHidden();
  return (
    <button type="button" className="hide-amounts" aria-pressed={hidden} aria-label="Hide amounts" onClick={() => hideAmounts(!hidden)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />{hidden && <path d="M4 20 20 4" />}</svg>
    </button>
  );
}

function AccountItem({ onChoose }: { onChoose: () => void }) {
  const clerk = useClerk();
  const { isSignedIn } = useAuth();
  if (!isSignedIn) return null;
  return <button type="button" onClick={() => { onChoose(); clerk.openUserProfile(); }}><NavIcon type="overview" /> Sign-in and security</button>;
}

/** Everything that is not about the open trip, behind the person's own face. */
export function PersonMenu({ unread, onInvite, onInstall }: { unread: number; onInvite: () => void; onInstall: () => void }) {
  const { peopleById, currentPersonId, session, requestSignOut } = useStore();
  const { key } = useLocation();
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const [payPal, setPayPal] = useState(false);
  const [lock, setLock] = useState(false);
  const [reading, setReading] = useState(false);
  const [notify, setNotify] = useState(false);
  const [lost, setLost] = useState(false);
  const me = peopleById.get(currentPersonId);
  const close = () => setOpenedAt(null);
  const choose = (action: () => void) => () => { close(); action(); };
  return (
    <>
      <button type="button" className="person-menu" aria-haspopup="dialog" aria-label="Menu" onClick={() => setOpenedAt(key)}>
        <Avatar person={me} size={40} />
      </button>
      {/* Going back closes it, because the address changed. */}
      {openedAt === key && (
        <Modal title={me?.name ?? "Menu"} variant="sheet" onClose={close}>
          <div className="mobile-more-sheet">
            <Link to="/?view=all" onClick={close}><NavIcon type="overview" /> All balances</Link>
            <Link to="/groups" onClick={close}><NavIcon type="groups" /> Trips and groups</Link>
            <Link to="/activity" onClick={close}><NavIcon type="activity" /> Activity {unread > 0 && <span className="unread-badge">{unread}<span className="sr-only"> unread</span></span>}</Link>
            {session.capabilities.manageInvites && <button type="button" onClick={choose(onInvite)}><NavIcon type="groups" /> Invitations</button>}
            {session.capabilities.reconcile && <Link to="/reconciliation" onClick={close}><NavIcon type="reconciliation" /> Reconciliation</Link>}
            {session.capabilities.notify && !isOldAddress() && <button type="button" onClick={choose(() => setNotify(true))}><NavIcon type="activity" /> Notifications</button>}
            <button type="button" onClick={choose(() => setPayPal(true))}><NavIcon type="settlements" /> How friends pay you</button>
            <button type="button" onClick={choose(() => setLock(true))}><NavIcon type="overview" /> App lock</button>
            {session.capabilities.readPictures && <button type="button" onClick={choose(() => setReading(true))}><NavIcon type="expenses" /> Read pictures with Google</button>}
            {canInstall() && <button type="button" onClick={choose(onInstall)}><NavIcon type="overview" /> Add to your phone</button>}
            {session.accountId !== "local-owner" && <button type="button" onClick={choose(() => setLost(true))}><NavIcon type="overview" /> Lost a phone?</button>}
            {session.accountId !== "local-owner" && <AccountItem onChoose={close} />}
            {requestSignOut && <button type="button" onClick={choose(requestSignOut)}><span className="nav-mark"><SignOutIcon /></span> Sign out</button>}
          </div>
        </Modal>
      )}
      {notify && <NotificationsModal onClose={() => setNotify(false)} />}
      {lost && <LostPhoneModal onClose={() => setLost(false)} />}
      {reading && <GoogleReadingModal onClose={() => setReading(false)} />}
      {lock && <AppLockModal onClose={() => setLock(false)} />}
      {payPal && <PayPalModal onClose={() => setPayPal(false)} />}
    </>
  );
}
