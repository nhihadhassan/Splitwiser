import { useState } from "react";
import { canNotify, notifiesHere, turnNotificationsOff, turnNotificationsOn } from "../notifications";
import { useStore } from "../store";
import { Modal } from "./Modal";

export function NotificationsModal({ onClose }: { onClose: () => void }) {
  const { session, getToken } = useStore();
  const [on, setOn] = useState(() => notifiesHere(session.accountId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const possible = canNotify();

  async function change() {
    if (!getToken) return;
    setBusy(true);
    setError("");
    try {
      await (on ? turnNotificationsOff(getToken) : turnNotificationsOn(session.accountId, getToken));
      setOn(!on);
    } catch (reason) {
      setError(navigator.onLine && reason instanceof Error ? reason.message : "This needs internet.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Notifications" variant="sheet" onClose={onClose} footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Done</button>{possible && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void change()}>{busy ? "One moment…" : on ? "Turn off" : "Turn on"}</button>}</>}>
      <div className="pay-sheet">
        <p role="status"><strong>{on ? "On for this phone." : "Off for this phone."}</strong></p>
        <p>We'll tell you when someone adds a cost you share, pays you back, confirms your payment, or writes in the chat.</p>
        <p>They never show amounts, or what was written.</p>
        {!possible && <p>On an iPhone, add FairShare to your Home Screen first, then open it from there.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
