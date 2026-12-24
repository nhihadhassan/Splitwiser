import { isInstalled, useAppShell } from "../appShell";
import { isOldAddress } from "../site";
import { useStore } from "../store";
import { Modal } from "./Modal";

/** Only worth offering in a browser tab at the current address. */
export const canInstall = () => !isInstalled() && !isOldAddress();

// iPads describe themselves as Macs, but no Mac has a touch screen.
const isApplePhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export function InstallModal({ onClose }: { onClose: () => void }) {
  const { installPrompt } = useAppShell();
  const { cloud } = useStore();
  const apple = isApplePhone();
  return (
    <Modal
      title="Add FairShare to your phone"
      onClose={onClose}
      footer={installPrompt && !apple
        ? <button className="btn btn-primary" type="button" onClick={() => { void installPrompt.prompt(); onClose(); }}>Add it</button>
        : undefined}
    >
      <div className="install-steps">
        <p>It opens like any other app, even without internet, and your phone won’t clear it out when you haven’t used it for a while.</p>
        {apple && cloud.pendingCount > 0 && (
          <p role="alert">Wait until this says Synced first. Changes still waiting in this browser don’t move to the Home Screen app.</p>
        )}
        {apple ? (
          <ol>
            <li>Tap Share in your browser.</li>
            <li>Choose Add to Home Screen.</li>
            <li>Open FairShare from your Home Screen and sign in there once, while you have internet.</li>
          </ol>
        ) : !installPrompt && (
          <ol>
            <li>Open your browser’s menu.</li>
            <li>Choose Install or Add to Home screen.</li>
            <li>Open FairShare from your Home screen once, while you have internet.</li>
          </ol>
        )}
      </div>
    </Modal>
  );
}
