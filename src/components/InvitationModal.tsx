import { useEffect, useId, useState } from "react";
import { useStore } from "../store";
import { Avatar } from "./Avatar";
import { Modal } from "./Modal";

type PendingInvitation = { id: string; emailAddress: string; personId: string };

export function InvitationModal({ onClose }: { onClose: () => void }) {
  const { state, getToken } = useStore();
  const fieldId = useId();
  const people = state.people.filter((person) => !person.claimed);
  const [personId, setPersonId] = useState(people[0]?.id ?? "");
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "sent">("idle");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<PendingInvitation[]>([]);
  const [cancelling, setCancelling] = useState(false);
  const [notice, setNotice] = useState("");
  const waiting = pending.find((invitation) => invitation.personId === personId);

  async function request<T>(method: "GET" | "POST" | "DELETE", body?: unknown): Promise<T> {
    const token = await getToken?.();
    const response = await fetch("/api/invitations", {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json().catch(() => null) as (T & { error?: string }) | null;
    if (!response.ok || !result) throw new Error(result?.error ?? "That didn’t work. Please try again.");
    return result;
  }

  useEffect(() => {
    let closed = false;
    // Only extra information: inviting still works if the list can't be loaded.
    request<{ invitations: PendingInvitation[] }>("GET")
      .then((result) => { if (!closed) setPending(result.invitations); })
      .catch(() => {});
    return () => { closed = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function cancel(invitation: PendingInvitation) {
    setCancelling(true);
    setError("");
    try {
      await request("DELETE", { id: invitation.id });
      setPending((list) => list.filter((item) => item.id !== invitation.id));
      setStatus("idle");
      setNotice(`Invitation to ${invitation.emailAddress} cancelled. Its link no longer works.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Invitation could not be cancelled.");
    } finally {
      setCancelling(false);
    }
  }

  async function send() {
    if (!getToken || !personId || !/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError("Choose an unclaimed person and enter a valid email address.");
      return;
    }
    setStatus("saving");
    setError("");
    setNotice("");
    try {
      const sent = await request<{ id: string; emailAddress: string }>("POST", { personId, email: email.trim() });
      setPending((list) => [...list.filter((item) => item.personId !== personId), { ...sent, personId }]);
      setStatus("sent");
    } catch (reason) {
      setStatus("idle");
      setError(reason instanceof Error ? reason.message : "Invitation could not be sent.");
    }
  }

  return (
    <Modal
      title="Invite someone"
      onClose={onClose}
      footer={status === "sent" ? (
        <button className="btn btn-primary" type="button" onClick={onClose}>Done</button>
      ) : (
        <>
          <button className="btn btn-secondary" type="button" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" type="button" onClick={() => void send()} disabled={status === "saving" || people.length === 0}>
            {status === "saving" ? "Sending…" : "Send invitation"}
          </button>
        </>
      )}
    >
      {status === "sent" ? (
        <>
          {error && <p className="form-error" role="alert">{error}</p>}
          <p role="status">Invitation sent to <strong>{waiting?.emailAddress ?? email.trim()}</strong>. After they sign in, they’ll see the trips you share.</p>
          {waiting && (
            <p>
              Wrong address?{" "}
              <button className="btn btn-secondary" type="button" onClick={() => void cancel(waiting)} disabled={cancelling}>
                {cancelling ? "Cancelling…" : "Cancel invitation"}
              </button>
            </p>
          )}
        </>
      ) : people.length === 0 ? (
        <p className="empty-inline">Everyone in this workspace already has an account.</p>
      ) : (
        <>
          {error && <p className="form-error" role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          <label className="field" htmlFor={`${fieldId}-person`}>
            <span>Invite as</span>
            <select id={`${fieldId}-person`} value={personId} onChange={(event) => setPersonId(event.target.value)}>
              {people.map((person) => <option value={person.id} key={person.id}>{person.name}</option>)}
            </select>
          </label>
          <div className="invite-person-preview">
            <Avatar person={state.people.find((person) => person.id === personId)} size={32} />
            <span>This account will belong to this person only. They’ll see every trip that includes them.</span>
          </div>
          {waiting && (
            <p>
              Already invited at <strong>{waiting.emailAddress}</strong>. Sending again replaces that invitation.{" "}
              <button className="btn btn-secondary" type="button" onClick={() => void cancel(waiting)} disabled={cancelling || status === "saving"}>
                {cancelling ? "Cancelling…" : "Cancel invitation"}
              </button>
            </p>
          )}
          <label className="field" htmlFor={`${fieldId}-email`}>
            <span>Email address</span>
            <input id={`${fieldId}-email`} type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="friend@example.com" />
          </label>
        </>
      )}
    </Modal>
  );
}
