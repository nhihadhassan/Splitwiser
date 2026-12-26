import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { canLock, isLockOn, turnLockOff, turnLockOn, unlock } from "../appLock";
import { useStore } from "../store";
import { BrandMark } from "./Icons";
import { Modal } from "./Modal";

/** Long enough to take a receipt photo or copy a bank detail without being asked again. */
const AWAY_MS = 60_000;

/** Covers everything, sheets included, without closing what was being typed underneath. */
export function AppLock() {
  const { session, requestSignOut } = useStore();
  const { accountId } = session;
  const [locked, setLocked] = useState(() => isLockOn(accountId));
  const [covered, setCovered] = useState(false);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  const leftAt = useRef(0);
  const shut = locked || covered;

  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-locked", shut);
    return () => {
      document.documentElement.removeAttribute("data-locked");
      document.documentElement.removeAttribute("data-lock-leaving");
    };
  }, [shut]);

  useEffect(() => {
    if (!shut) return;
    // A sheet underneath listens for Escape and would lose what was typed.
    const keep = (event: KeyboardEvent) => { if (event.key === "Escape" && !document.documentElement.hasAttribute("data-lock-leaving")) event.stopPropagation(); };
    window.addEventListener("keydown", keep, true);
    return () => window.removeEventListener("keydown", keep, true);
  }, [shut]);

  useEffect(() => {
    const change = () => {
      if (!isLockOn(accountId)) return;
      if (document.visibilityState === "hidden") {
        leftAt.current = Date.now();
        // Also hides the ledger from the picture in the app switcher.
        setCovered(true);
        return;
      }
      if (leftAt.current && Math.abs(Date.now() - leftAt.current) > AWAY_MS) setLocked(true);
      setCovered(false);
    };
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, [accountId]);

  const open = useCallback(async () => {
    setAsking(true);
    setFailed(false);
    const passed = await unlock(accountId);
    setAsking(false);
    setFailed(!passed);
    if (passed) setLocked(false);
  }, [accountId]);

  if (!shut) return null;
  return createPortal(
    <div className="app-lock" role="dialog" aria-modal="true" aria-label="FairShare is locked">
      <BrandMark />
      {locked && <>
        <h1>FairShare is locked</h1>
        <button type="button" className="btn btn-primary" autoFocus disabled={asking} onClick={() => void open()}>{asking ? "Checking…" : "Unlock"}</button>
        {failed && <p role="alert">Your phone did not confirm it was you. Try again{requestSignOut ? ", or sign out and back in to remove the lock" : ""}.</p>}
        {requestSignOut && <button type="button" className="btn btn-secondary" onClick={() => { document.documentElement.setAttribute("data-lock-leaving", ""); requestSignOut(); }}>Sign out</button>}
      </>}
    </div>,
    document.body,
  );
}

export function AppLockModal({ onClose }: { onClose: () => void }) {
  const { session } = useStore();
  const { accountId } = session;
  const [on, setOn] = useState(() => isLockOn(accountId));
  const [possible, setPossible] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { void canLock().then(setPossible); }, []);

  async function change() {
    setBusy(true);
    setError("");
    try {
      if (!on) await turnLockOn(accountId);
      // Turning it off needs the same check, or anyone holding the phone could.
      else if (await unlock(accountId)) turnLockOff(accountId);
      else throw new Error("not confirmed");
      setOn(!on);
    } catch {
      setError("Your phone did not confirm it was you. Nothing changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="App lock"
      variant="sheet"
      onClose={onClose}
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Done</button><button type="button" className="btn btn-primary" disabled={busy || (!on && !possible)} onClick={() => void change()}>{on ? "Turn off" : "Turn on"}</button></>}
    >
      <div className="pay-sheet">
        <p><strong>{on ? "The lock is on for this phone." : "The lock is off."}</strong></p>
        <p>When it is on, FairShare asks for your face, fingerprint or phone passcode when it opens, and after a minute away.</p>
        <p className="quick-hint">It keeps out someone holding your unlocked phone. It does not replace the phone's own passcode.</p>
        {possible === false && !on && <p role="alert">This phone or browser can't do that yet. Set up Face ID, a fingerprint or a passcode first.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
