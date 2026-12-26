import { useId, useState, type FormEvent } from "react";
import { useStore } from "../store";
import { payPalName } from "../utils/payPal";
import { Modal } from "./Modal";

/** Each person sets only their own name, so nobody can send someone's money elsewhere. */
export function PayPalModal({ onClose }: { onClose: () => void }) {
  const { dispatch, peopleById, currentPersonId } = useStore();
  const id = useId();
  const saved = peopleById.get(currentPersonId)?.payPal;
  const [text, setText] = useState(saved ?? "");
  const [error, setError] = useState("");

  function save(event: FormEvent) {
    event.preventDefault();
    const name = text.trim() ? payPalName(text) : undefined;
    if (name === null) return setError("That does not look like a PayPal.Me name. It has only letters and numbers.");
    if (name !== saved) dispatch({ type: "setPayPal", name });
    onClose();
  }

  return (
    <Modal title="How friends pay you" variant="sheet" onClose={onClose} footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button type="submit" form={id} className="btn btn-primary">Save</button></>}>
      <form id={id} className="trip-item-form" onSubmit={save}>
        <div className="field">
          <label htmlFor={`${id}-name`}>Your PayPal.Me name</label>
          <input id={`${id}-name`} type="text" value={text} maxLength={100} autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="yourname, or paypal.me/yourname" onChange={(event) => setText(event.target.value)} />
        </div>
        <p className="quick-hint">People you share a group with see it when they owe you. Leave it empty to remove it. FairShare never sees your PayPal account.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}
