import { useEffect, useRef, useState } from "react";
import type { Group } from "../types";
import { uid, useStore } from "../store";
import { today } from "../utils/dates";
import { centsToInput, exactMoney as formatMoney } from "../utils/money";
import { payPalLink } from "../utils/payPal";
import { Modal } from "./Modal";
import type { SettlementPrefill } from "./SettleUpModal";

/** One line to copy into a bank app. Says so once it is copied. */
function CopyRow({ label, value, copies = value }: { label: string; value: string; copies?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(copies);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      // The text stays on screen, ready to be selected by hand.
    }
  }

  return (
    <div className="copy-row">
      <span><small>{label}</small><strong>{value}</strong></span>
      <button type="button" className="btn btn-secondary" onClick={() => void copy()}><span aria-live="polite">{copied ? "Copied" : "Copy"}</span><span className="sr-only"> {label.toLowerCase()}</span></button>
    </div>
  );
}

/**
 * Everything needed to pay someone back outside the app. Opening PayPal or
 * copying a detail records nothing: only the button at the bottom does.
 */
export function PaySheet({ group, debt, currency, onOther, onClose }: { group: Group; debt: SettlementPrefill; currency: string; onOther: () => void; onClose: () => void }) {
  const { dispatch, currentPersonId, peopleById } = useStore();
  const [error, setError] = useState("");
  const to = peopleById.get(debt.toId);
  const name = to?.name ?? "them";
  const payPal = payPalLink(to?.payPal, debt.amount, currency);

  function record() {
    try {
      dispatch({
        type: "addSettlement",
        settlement: { id: uid(), fromId: debt.fromId, toId: debt.toId, amount: debt.amount, currency, date: today(), groupId: group.id, createdAt: Date.now(), createdBy: currentPersonId },
      });
    } catch (reason) {
      return setError(reason instanceof Error ? reason.message : "This payment could not be recorded.");
    }
    onClose();
  }

  return (
    <Modal
      title={`Pay ${name}`}
      variant="sheet"
      onClose={onClose}
      footer={<><button type="button" className="btn btn-secondary" onClick={onOther}>Another amount</button><button type="button" className="btn btn-primary" onClick={record}>I've paid</button></>}
    >
      <div className="pay-sheet">
        <p className="pay-amount">{formatMoney(debt.amount, currency)}</p>
        <CopyRow label="Amount" value={formatMoney(debt.amount, currency)} copies={centsToInput(debt.amount)} />
        {to?.email && <CopyRow label="Email for an e-Transfer" value={to.email} />}
        <CopyRow label="Message" value={`${group.name}, settling up`} />
        {payPal && <a className="btn btn-secondary" href={payPal} target="_blank" rel="noopener noreferrer">Open PayPal with the amount</a>}
        <p className="quick-hint">Send the money first, then tap “I've paid”.{to?.claimed ? ` ${name} is asked to confirm it arrived.` : ""}</p>
        {to?.email && <p className="quick-hint">Check the email with {name} before sending. It is the one they were invited with.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
