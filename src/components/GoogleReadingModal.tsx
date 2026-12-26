import { useState } from "react";
import { allowGoogle, mayAskGoogle } from "../assist";
import { useStore } from "../store";
import { Modal } from "./Modal";

export function GoogleReadingModal({ onClose }: { onClose: () => void }) {
  const { session } = useStore();
  const [on, setOn] = useState(() => mayAskGoogle(session.accountId));
  const change = () => { allowGoogle(session.accountId, !on); setOn(!on); };
  return (
    <Modal title="Read pictures with Google" variant="sheet" onClose={onClose} footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Done</button><button type="button" className="btn btn-primary" onClick={change}>{on ? "Turn off" : "I'm 18 or older, turn on"}</button></>}>
      <div className="pay-sheet">
        <p><strong>{on ? "It is on for this phone." : "It is off."}</strong></p>
        <p>Google's AI reads faded or long receipts better than your phone can, and finds the place in a screenshot. You still check everything before it is saved.</p>
        <p><strong>What Google gets:</strong> the picture, and nothing about who you are or your group. On its free service, Google can use pictures to improve its products, and its reviewers can look at them.</p>
        <p><strong>Cover names, card digits and addresses first,</strong> or keep this off. Without it, receipts are read on your phone, as now.</p>
      </div>
    </Modal>
  );
}
