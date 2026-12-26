import { useEffect, useMemo, useState } from "react";
import { UserButton } from "@clerk/react";
import { matchPath, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { hasReachedCloud, useStore } from "../store";
import { useRefreshRates } from "../fx";
import { balancesWith, buildLedgersByCurrency } from "../utils/balances";
import { formatMoney } from "../utils/money";
import { Avatar } from "./Avatar";
import { DeferredAddExpenseModal, preloadAddExpenseModal } from "./DeferredAddExpenseModal";
import { AddFriendModal } from "./AddFriendModal";
import { CloudStatusBadge } from "./CloudStatusBadge";
import { GroupModal } from "./GroupModal";
import { InstallModal, canInstall } from "./InstallModal";
import { InvitationModal } from "./InvitationModal";
import { BrandMark, GroupBadge, NavIcon, SignOutIcon } from "./Icons";
import { loadSocialUnreadSummary } from "../social";
import { Modal } from "./Modal";
import { POSTCARD } from "../design/look";
import { HideAmounts, PersonMenu, PostcardNav } from "./PostcardShell";
import { MovedNotice } from "./MovedNotice";
import { SiteFooter } from "./SiteFooter";
import { UpdateNotice } from "./UpdateNotice";

export function Layout() {
  const { state, peopleById, currentPersonId, session, undo, cloud, getToken, requestSignOut } = useStore();
  const { pathname } = useLocation();
  useRefreshRates(state.expenses);
  const [addingFriend, setAddingFriend] = useState(false);
  const [addingGroup, setAddingGroup] = useState(false);
  const [addingExpense, setAddingExpense] = useState(false);
  const [showingMore, setShowingMore] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [unread, setUnread] = useState<Record<string, number>>({});

  // Waits for the ledger, so the server can answer from the same read. Saves and
  // refreshes do not repeat it; opening another page or coming back to the app does.
  const reachedCloud = hasReachedCloud(cloud.status);
  useEffect(() => {
    if (!getToken || !reachedCloud) return;
    let live = true;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void loadSocialUnreadSummary(getToken).then((summary) => { if (live) setUnread(summary.unreadByGroup); }).catch(() => { if (live) setUnread({}); });
    };
    refresh();
    window.addEventListener("focus", refresh);
    const worker = "serviceWorker" in navigator ? navigator.serviceWorker : undefined;
    worker?.addEventListener("message", refresh);
    return () => { live = false; window.removeEventListener("focus", refresh); worker?.removeEventListener("message", refresh); };
  }, [getToken, pathname, reachedCloud]);
  // A tapped notification, while the app was already open.
  const navigate = useNavigate();
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const open = (event: MessageEvent) => {
      const { type, url } = (event.data ?? {}) as { type?: string; url?: string };
      if (type === "open" && url && /^\/(?!\/)/.test(url)) navigate(url);
    };
    navigator.serviceWorker.addEventListener("message", open);
    return () => navigator.serviceWorker.removeEventListener("message", open);
  }, [navigate]);
  const totalUnread = Object.values(unread).reduce((sum, count) => sum + count, 0);

  const friendBalances = useMemo(() => Array.from(buildLedgersByCurrency(state), ([currency, ledger]) => ({
    currency,
    balances: balancesWith(ledger, currentPersonId),
  })), [currentPersonId, state]);

  const me = peopleById.get(currentPersonId);
  // A cost added from a trip or a friend's page belongs there.
  const openGroupId = matchPath("/groups/:id", pathname)?.params.id;
  const openGroup = state.groups.find((group) => group.id === openGroupId && group.status !== "closed");
  const openFriendId = matchPath("/friends/:id", pathname)?.params.id;
  const openFriend = openFriendId !== currentPersonId && openFriendId ? peopleById.get(openFriendId) : undefined;
  const showGlobalAddExpense = ["/", "/activity", "/groups", "/reconciliation"].includes(pathname) || (POSTCARD && Boolean(openGroup));

  useEffect(() => {
    if (!POSTCARD || !showGlobalAddExpense) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "n" || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.defaultPrevented) return;
      // Not while typing, with a sheet open, or behind the lock.
      if ((event.target as HTMLElement).closest?.("input, textarea, select, [contenteditable]") || document.querySelector("[role=dialog], [data-locked]")) return;
      event.preventDefault();
      setAddingExpense(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showGlobalAddExpense]);

  return (
    <>
      <header className="topbar">
        <NavLink to="/" className="brand" aria-label="FairShare overview">
          <BrandMark /> <span className="brand-name">FAIRSHARE</span>
        </NavLink>
        <div className="spacer" />
        {showGlobalAddExpense && (
          <button
            className="btn btn-secondary top-action"
            type="button"
            onPointerEnter={preloadAddExpenseModal}
            onFocus={preloadAddExpenseModal}
            onPointerDown={preloadAddExpenseModal}
            onClick={() => setAddingExpense(true)}
            aria-label="Add expense"
            title={POSTCARD ? "Add expense (N)" : undefined}
            aria-keyshortcuts={POSTCARD ? "n" : undefined}
          >
            <span className="top-action-icon" aria-hidden="true">+</span>
            <span className="top-action-label">Add expense</span>
          </button>
        )}
        <CloudStatusBadge />
        {POSTCARD && <HideAmounts />}
        {POSTCARD ? <PersonMenu unread={totalUnread} onInvite={() => setInviting(true)} onInstall={() => setInstalling(true)} /> : <div className="user">
          <Avatar person={me} size={26} />
          <span className="user-name">{me?.name}</span>
          {session.accountId !== "local-owner" && (
            // Clerk's own sign-out cannot ask about unsent changes, so ours replaces it.
            <UserButton appearance={{ elements: { userButtonPopoverActionButton__signOut: { display: "none" }, userButtonPopoverActionButton__signOutAll: { display: "none" } } }}>
              {requestSignOut && (
                <UserButton.MenuItems>
                  <UserButton.Action label="Sign out" labelIcon={<SignOutIcon />} onClick={requestSignOut} />
                </UserButton.MenuItems>
              )}
            </UserButton>
          )}
        </div>}
      </header>

      <div className="layout">
        <nav className="nav">
          <NavLink to="/" className="side-brand">
            <BrandMark /> FAIRSHARE
          </NavLink>
          <NavLink to={POSTCARD ? "/?view=all" : "/"} end className="nav-link">
            <NavIcon type="overview" /> Overview
          </NavLink>
          <NavLink to="/groups" end className="nav-link">
            <NavIcon type="groups" /> Groups
          </NavLink>
          <NavLink to="/activity" className="nav-link">
            <NavIcon type="activity" /> Activity {totalUnread > 0 && <span className="unread-badge">{totalUnread}</span>}
          </NavLink>
          {session.capabilities.reconcile && (
            <NavLink to="/reconciliation" className="nav-link">
              <NavIcon type="reconciliation" /> Reconcile
            </NavLink>
          )}

          <div className="nav-section">
            <span>Groups</span>
            {session.capabilities.manageAllGroups && <button onClick={() => setAddingGroup(true)}>+ add</button>}
          </div>
          {state.groups.length === 0 && <div className="nav-empty">No groups yet</div>}
          {state.groups.map((g) => (
            <NavLink key={g.id} to={`/groups/${g.id}`} className="nav-sub">
              <GroupBadge type={g.type} name={g.name} icon={g.icon} size={28} /> {g.name}
              {unread[g.id] > 0 && <span className="unread-badge">{unread[g.id]}</span>}
            </NavLink>
          ))}

          <div className="nav-section">
            <span>Friends</span>
            {session.capabilities.manageAllGroups && <button onClick={() => setAddingFriend(true)}>+ add</button>}
          </div>
          {session.capabilities.manageInvites && (
            <button className="nav-sub nav-invite" type="button" onClick={() => setInviting(true)}>
              <NavIcon type="groups" /> Invite a member
            </button>
          )}
          {state.people.filter((p) => p.id !== currentPersonId).length === 0 && (
            <div className="nav-empty">No friends yet</div>
          )}
          {state.people
            .filter((p) => p.id !== currentPersonId)
            .map((p) => {
              const balances = friendBalances.flatMap(({ currency, balances }) => {
                const balance = balances.get(p.id) ?? 0;
                return balance === 0 ? [] : [{ currency, balance }];
              });
              return (
                <NavLink key={p.id} to={`/friends/${p.id}`} className="nav-sub">
                  <Avatar person={p} size={18} /> {p.name}
                  {balances.length > 0 && (
                    <span className="amount nav-amounts">
                      {balances.map(({ currency, balance }) => (
                        <span key={currency} className={balance > 0 ? "pos" : "neg"}>
                          {formatMoney(Math.abs(balance), currency)}
                        </span>
                      ))}
                    </span>
                  )}
                </NavLink>
              );
            })}
        </nav>

        <UpdateNotice />
        <MovedNotice signedIn />
        <Outlet context={unread} />
        <SiteFooter />
      </div>

      {POSTCARD ? <PostcardNav openGroupId={openGroupId} unread={unread} onAdd={() => setAddingExpense(true)} /> : <nav className="mobile-nav" aria-label="Primary navigation">
        <NavLink to="/" end>
          <span><NavIcon type="overview" /></span>
          Overview
        </NavLink>
        <NavLink to="/groups">
          <span><NavIcon type="groups" /></span>
          Groups
        </NavLink>
        <button
          className="mobile-add"
          type="button"
          onPointerEnter={preloadAddExpenseModal}
          onFocus={preloadAddExpenseModal}
          onPointerDown={preloadAddExpenseModal}
          onClick={() => setAddingExpense(true)}
          aria-label="Add expense"
        >
          <span aria-hidden="true">+</span>
          Add
        </button>
        <NavLink to="/activity">
          <span><NavIcon type="activity" />{totalUnread > 0 && <b className="unread-badge">{totalUnread}</b>}</span>
          Activity
        </NavLink>
        <button type="button" onClick={() => setShowingMore(true)}>
          <span aria-hidden="true">•••</span>
          More
        </button>
      </nav>}

      {showingMore && (
        <Modal title="More" variant="sheet" onClose={() => setShowingMore(false)}>
          <div className="mobile-more-sheet">
            <NavLink to="/activity?type=expense" onClick={() => setShowingMore(false)}><NavIcon type="expenses" /> All expenses</NavLink>
            <NavLink to="/?settle=1" onClick={() => setShowingMore(false)}><NavIcon type="settlements" /> Settlements</NavLink>
            {session.capabilities.manageInvites && <button type="button" onClick={() => { setShowingMore(false); setInviting(true); }}><NavIcon type="groups" /> Invitations</button>}
            {session.capabilities.reconcile && <NavLink to="/reconciliation" onClick={() => setShowingMore(false)}><NavIcon type="reconciliation" /> Advanced reconciliation</NavLink>}
            {canInstall() && <button type="button" onClick={() => { setShowingMore(false); setInstalling(true); }}><NavIcon type="overview" /> Add to your phone</button>}
          </div>
        </Modal>
      )}

      {undo && (
        <div className="undo-toast" role="status">
          <span>{undo.message}</span>
          <button type="button" onClick={undo.run}>Undo</button>
        </div>
      )}

      {addingFriend && <AddFriendModal onClose={() => setAddingFriend(false)} />}
      {addingGroup && <GroupModal onClose={() => setAddingGroup(false)} />}
      {addingExpense && <DeferredAddExpenseModal groupId={openGroup?.id} friendId={openFriend?.id} onClose={() => setAddingExpense(false)} />}
      {inviting && <InvitationModal onClose={() => setInviting(false)} />}
      {installing && <InstallModal onClose={() => setInstalling(false)} />}
    </>
  );
}
