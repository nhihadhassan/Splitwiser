import { useNavigate } from "react-router-dom";
import { tripPins } from "../mapPins";
import { useStore } from "../store";
import { tripLink } from "../tripViews";
import { DeferredMap } from "./DeferredMap";
import { Modal } from "./Modal";

/** Every trip with a pin, on a globe to spin. */
export function GlobeModal({ onClose }: { onClose: () => void }) {
  const { state } = useStore();
  const navigate = useNavigate();
  const pins = tripPins(state);
  return (
    <Modal title="Around the world" onClose={onClose}>
      <DeferredMap globe pins={pins} onPin={(id) => { onClose(); navigate(tripLink(id)); }} />
      <p className="places-hint">{pins.length === 1 ? "One trip so far." : `${pins.length} trips.`} Tap a pin to open it.</p>
    </Modal>
  );
}
