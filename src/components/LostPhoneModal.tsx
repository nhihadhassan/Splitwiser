import { useAuth } from "@clerk/react";
import { useState } from "react";
import { useStore } from "../store";
import { ConfirmDialog } from "./Dialog";
import { Modal } from "./Modal";

/** Signs someone out on every phone. The owner can do it for a friend who has no other phone. */
export function LostPhoneModal({ onClose }: { onClose: () => void }) {
  const { state, session, currentPersonId, getToken } = useStore();
  const { sessionId } = useAuth();
  const [asking, setAsking] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const others = session.role === "owner" ? state.people.filter((person) => person.claimed && person.id !== currentPersonId) : [];

  async function signOut({ id, name }: { id: string; name: string }) {
    setAsking(null);
    setBusy(true);
    setError("");
    setDone("");
    try {
      const token = await getToken?.();
      const response = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ signOut: id, ...(id === currentPersonId && { keep: sessionId }) }),
      });
      const reply = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(reply?.error ?? "That did not work. Please try again.");
      setDone(id === currentPersonId ? "Your other phones and computers are signed out." : `${name} is signed out everywhere.`);
    } catch (reason) {
      setError(navigator.onLine && reason instanceof Error ? reason.message : "This needs internet.");
    } finally {
      setBusy(false);
    }
  }

  if (asking) {
    const mine = asking.id === currentPersonId;
    return <ConfirmDialog title={mine ? "Sign out your other phones?" : `Sign out ${asking.name} everywhere?`} description={`${mine ? "You stay signed in here." : `${asking.name} can sign in again with their email.`} Changes not sent yet stay on that phone, and can only be sent after signing in there again.`} confirmLabel="Sign out" tone="danger" onConfirm={() => void signOut(asking)} onCancel={() => setAsking(null)} />;
  }
  return (
    <Modal title="Lost a phone?" variant="sheet" onClose={onClose} footer={<button type="button" className="btn btn-secondary" onClick={onClose}>Done</button>}>
      <div className="pay-sheet">
        <p>Signing out removes the saved costs from a phone within about a minute, as soon as FairShare is open there with internet. A phone that stays offline keeps its copy, so also erase it with Find My iPhone or Google's Find Hub.</p>
        {done && <p role="status"><strong>{done}</strong></p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAsking({ id: currentPersonId, name: "you" })}>Sign out my other phones</button>
        {others.map((person) => <button key={person.id} type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAsking(person)}>Sign out {person.name} everywhere</button>)}
        {session.role !== "owner" && <p className="field-help">No other phone to sign in on? The person who runs your group can sign you out from theirs.</p>}
      </div>
    </Modal>
  );
}
