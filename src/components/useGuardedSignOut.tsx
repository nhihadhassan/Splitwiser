import { useCallback, useRef, useState, type ReactNode } from "react";
import { loadOfflineAccount, unsentCount as countUnsent } from "../offline";
import { ConfirmDialog } from "./Dialog";

/** Signing out erases this account from the device, so confirm first if that would lose unsent changes. */
export function useGuardedSignOut(
  accountId: string,
  pendingCount: number,
  onSignOut?: () => Promise<void>,
): { request: (() => void) | null; dialog: ReactNode } {
  const [unsentCount, setUnsentCount] = useState(0);
  const [failed, setFailed] = useState(false);
  const pending = useRef(pendingCount);
  pending.current = pendingCount;

  const signOut = useCallback(() => {
    setUnsentCount(0);
    onSignOut?.().catch(() => setFailed(true));
  }, [onSignOut]);

  const request = useCallback(async () => {
    // Another tab may have queued changes that this one has not loaded.
    const stored = await loadOfflineAccount(accountId).catch(() => null);
    const count = Math.max(pending.current, countUnsent(stored));
    if (count) setUnsentCount(count);
    else signOut();
  }, [accountId, signOut]);

  const requestSignOut = useCallback(() => { void request(); }, [request]);

  let dialog: ReactNode = null;
  if (unsentCount) {
    const changes = unsentCount === 1 ? "1 change has" : `${unsentCount} changes have`;
    dialog = (
      <ConfirmDialog
        title="Sign out and lose unsent changes?"
        description={`${changes} not been saved online yet. Signing out permanently deletes ${unsentCount === 1 ? "it" : "them"} from this device.`}
        confirmLabel="Delete and sign out"
        cancelLabel="Stay signed in"
        tone="danger"
        onConfirm={signOut}
        onCancel={() => setUnsentCount(0)}
      />
    );
  } else if (failed) {
    dialog = (
      <ConfirmDialog
        title="Could not sign out"
        description="You are still signed in and nothing was deleted. Check your connection and try again."
        confirmLabel="Try again"
        onConfirm={() => { setFailed(false); requestSignOut(); }}
        onCancel={() => setFailed(false)}
      />
    );
  }
  return { request: onSignOut ? requestSignOut : null, dialog };
}
