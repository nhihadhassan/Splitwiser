import { useEffect, useState, type ReactNode } from "react";
import { countUnsentChanges, loadOfflineAccount, unsentCount } from "../offline";
import { isOldAddress, NEW_SITE_HOST, NEW_SITE_URL } from "../site";
import { useStore } from "../store";

const changes = (count: number) => (count === 1 ? "1 change" : `${count} changes`);

function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <aside className="moved-notice" aria-labelledby="moved-notice-title">
      <div>
        <h2 id="moved-notice-title">FairShare has moved</h2>
        <p role="status">{children}</p>
      </div>
      {action}
    </aside>
  );
}

function SignedInNotice() {
  const { cloud, session } = useStore();
  const [storedCount, setStoredCount] = useState(0);
  const { pendingCount, status } = cloud;

  // Whatever another tab had queued may have synced since it was counted.
  useEffect(() => setStoredCount(0), [pendingCount, status]);

  const leave = async () => {
    // Another tab may have queued changes that this one has not loaded.
    const stored = await loadOfflineAccount(session.accountId).catch(() => null);
    const count = unsentCount(stored);
    if (count) setStoredCount(count);
    else window.location.assign(NEW_SITE_URL);
  };

  if (status === "conflict") {
    return <Notice>Before you switch, open the sync status at the top and decide what to do with the changes waiting there.</Notice>;
  }
  if (status === "offline") {
    return (
      <Notice>
        {pendingCount > 0
          ? `${changes(pendingCount)} not saved online yet. Connect to the internet and stay here until everything is synced.`
          : `Connect to the internet, then switch to ${NEW_SITE_HOST}.`}
      </Notice>
    );
  }
  if (status === "error") {
    return (
      <Notice action={<button className="btn btn-secondary" type="button" onClick={() => void cloud.retry()}>Try again</button>}>
        {pendingCount > 0
          ? `${changes(pendingCount)} not saved online yet. Stay here until everything is synced.`
          : "Sync is paused. Try again before you switch."}
      </Notice>
    );
  }
  if (status !== "synced" || pendingCount > 0) {
    return <Notice>{pendingCount > 0 ? `Saving ${changes(pendingCount)}. Stay here until everything is synced.` : "Checking that everything is saved before you switch."}</Notice>;
  }
  return (
    <Notice action={<button className="btn btn-primary" type="button" onClick={() => void leave()}>Go to the new address</button>}>
      {storedCount > 0
        ? `Another FairShare tab has ${changes(storedCount)} not saved online yet. Open that tab and wait until it says Synced, or reload this page.`
        : `Everything is saved. Use ${NEW_SITE_HOST} from now on. Your groups and expenses are already there; just sign in again.`}
    </Notice>
  );
}

function SignedOutNotice() {
  const [unsent, setUnsent] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    // Storage that cannot be opened cannot be holding unsent changes either.
    void countUnsentChanges().catch(() => 0).then((count) => { if (live) setUnsent(count); });
    return () => { live = false; };
  }, []);

  if (unsent === null) return null;
  if (unsent > 0) {
    return <Notice>This browser has {changes(unsent)} not saved online yet. Sign in here first, so {unsent === 1 ? "it" : "they"} can sync before you switch.</Notice>;
  }
  return (
    <Notice action={<a className="btn btn-primary" href={NEW_SITE_URL}>Go to the new address</a>}>
      Sign in at {NEW_SITE_HOST} from now on. Your groups and expenses are already there.
    </Notice>
  );
}

/** Points people at the old address to the new one, once nothing would be left behind. */
export function MovedNotice({ signedIn }: { signedIn: boolean }) {
  if (!isOldAddress()) return null;
  return signedIn ? <SignedInNotice /> : <SignedOutNotice />;
}
