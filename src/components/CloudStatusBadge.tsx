import { useEffect, useState } from "react";
import { useAppShell } from "../appShell";
import { itemFor, targetOf } from "../domain";
import { familyOf, type ParkedChange } from "../offline";
import { photoInTheWay } from "../photos";
import { isReaderSaved, saveReader } from "../receiptReader";
import { maskText } from "../utils/money";
import { useStore, type CloudStatus } from "../store";
import { formatMoney } from "../utils/money";
import { BackupPanel } from "./BackupPanel";
import { Modal } from "./Modal";

const STATUS_COPY: Record<CloudStatus, { label: string; detail: string }> = {
  local: {
    label: "Local only",
    detail: "This synthetic development workspace stays on this device.",
  },
  offline: {
    label: "Offline",
    detail: "You’re viewing the saved ledger. Changes sync when you reconnect.",
  },
  connecting: {
    label: "Connecting…",
    detail: "Connecting this ledger to its online copy.",
  },
  saving: {
    label: "Saving…",
    detail: "Saving your latest changes online.",
  },
  synced: {
    label: "Synced",
    detail: "Your ledger is successfully synced to the cloud.",
  },
  error: {
    label: "Sync paused",
    detail: "Online saving needs attention. Review the connection and retry.",
  },
  conflict: {
    label: "Needs a choice",
    detail: "Everything else is saved. These changes stay on this device until you decide.",
  },
};

const changesText = (count: number) => `${count} ${count === 1 ? "change" : "changes"}`;

function HeldChange({ entry, dependents }: { entry: ParkedChange; dependents: number }) {
  const { state, cloud } = useStore();
  const [working, setWorking] = useState(false);
  const { command, code, reason } = entry;
  const { mutation } = command;
  const label = maskText(command.label ?? "Unsaved change");
  const current = itemFor(state, mutation) as { description?: string; name?: string; title?: string; amount?: number; homeCurrency?: string } | undefined;
  const removed = Boolean(targetOf(mutation)) && !current && (code === "clash" || code === "gone");
  const clash = code === "clash" && !removed;
  const run = (action: (id: string) => Promise<void>) => () => {
    setWorking(true);
    void action(command.id).finally(() => setWorking(false));
  };
  const button = (text: string, action: (id: string) => Promise<void>, kind: string) => (
    <button className={`btn ${kind}`} type="button" disabled={working} aria-label={`${text}: ${label}`} onClick={run(action)}>{text}</button>
  );
  // Only an edit has anything to put back.
  const canAddBack = mutation.type === "updateExpense" || mutation.type === "updateGroup" || mutation.type === "updateTripItem";

  return (
    <li className="held-change">
      <strong>{label}</strong>
      {clash ? (
        <>
          <p>{mutation.type === "attachReceipt" ? "Someone else added a photo to this cost. Keep yours or theirs?" : "Someone else changed this. Keep yours or theirs?"}</p>
          {current && mutation.type !== "attachReceipt" && <p className="held-change-note">Theirs: {current.description ?? current.name ?? current.title ?? "a payment"}{current.amount != null && `, ${formatMoney(current.amount, current.homeCurrency)}`}</p>}
        </>
      ) : <p>{removed ? "Someone else removed this." : reason}</p>}
      {code === "stale" && mutation.type === "deleteGroup" && <p className="held-change-note">Trying again deletes the group with everything now in it.</p>}
      {(mutation.type === "updateReconciliation" || mutation.type === "updateLinkedExpense") && <p className="held-change-note">Trying again replaces the current reconciliation work with this older copy.</p>}
      {dependents > 0 && <p className="held-change-note">{dependents === 1 ? "1 later change depends on this one and goes with it." : `${dependents} later changes depend on this one and go with it.`}</p>}
      <div className="held-change-actions">
        {clash ? (
          <>{button("Keep mine", cloud.retryParked, "btn-primary")}{button("Keep theirs", cloud.discardParked, "btn-secondary")}</>
        ) : (
          <>
            {removed ? canAddBack && button("Add it back", cloud.retryParked, "btn-primary") : button("Try again", cloud.retryParked, "btn-primary")}
            {button("Discard", cloud.discardParked, "btn-secondary")}
          </>
        )}
      </div>
    </li>
  );
}

/** One row per held change; anything built on it is decided with it. */
function HeldChanges({ parked }: { parked: ParkedChange[] }) {
  const ids = new Set(parked.map((entry) => entry.command.id));
  const roots = parked.filter((entry) => !entry.dependsOn || !ids.has(entry.dependsOn));
  return (
    <ul className="held-list" aria-label="Changes waiting for your decision">
      {roots.map((entry) => <HeldChange key={entry.command.id} entry={entry} dependents={familyOf(parked, entry.command.id).length - 1} />)}
    </ul>
  );
}

/** Photos that stopped being sent. Those still on their way need nothing from anyone. */
function StuckPhotos() {
  const { state, photos } = useStore();
  const stuck = photos.waiting.filter((photo) => photos.problems[photo.id]);
  if (!stuck.length) return null;
  return (
    <ul className="held-list" aria-label="Photos that could not be sent">
      {stuck.map((photo) => {
        const label = `Photo for “${state.expenses.find((expense) => expense.id === photo.expenseId)?.description ?? "a cost"}”`;
        const clash = Boolean(photoInTheWay(photo, state));
        const [again, drop] = clash ? ["Use mine", "Keep theirs"] : ["Try again", "Discard"];
        return (
          <li key={photo.id} className="held-change">
            <strong>{label}</strong>
            <p>{photos.problems[photo.id]}</p>
            <p className="held-change-note">The cost itself is saved.</p>
            <div className="held-change-actions">
              <button className="btn btn-primary" type="button" aria-label={`${again}: ${label}`} onClick={() => void photos.retry(photo.id)}>{again}</button>
              <button className="btn btn-secondary" type="button" aria-label={`${drop}: ${label}`} onClick={() => void photos.discard([photo.id])}>{drop}</button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const READER_LANGUAGES = ["eng", "por"] as const;

/** Lets someone get the receipt reader before they travel. */
function ReceiptReaderSetting() {
  const [status, setStatus] = useState<"checking" | "missing" | "saving" | "saved" | "failed">("checking");
  useEffect(() => {
    void isReaderSaved([...READER_LANGUAGES]).then((saved) => setStatus(saved ? "saved" : "missing"));
  }, []);
  const save = () => {
    setStatus("saving");
    saveReader([...READER_LANGUAGES]).then((saved) => setStatus(saved ? "saved" : "failed"), () => setStatus("failed"));
  };
  if (status === "checking") return null;
  if (status === "saved") return <small>Receipts in English and Portuguese can be read without internet.</small>;
  return (
    <div>
      <button className="btn btn-secondary" type="button" disabled={status === "saving"} onClick={save}>
        {status === "saving" ? "Saving receipt reader…" : "Read receipts offline"}
      </button>
      <small role="status">{status === "failed" ? "The receipt reader couldn’t be saved. Check your connection and free space, then try again." : "Saves the English and Portuguese receipt reader on this device, about 6 MB."}</small>
    </div>
  );
}

export function CloudStatusBadge() {
  const { cloud, photos } = useStore();
  const { opensOffline } = useAppShell();
  const [open, setOpen] = useState(false);
  const copy = STATUS_COPY[cloud.status];
  let detail = copy.detail;
  if (cloud.status === "saving" && cloud.queuedCount > 0) detail = `Saving ${changesText(cloud.queuedCount)} online.`;
  else if (cloud.status === "saving" && photos.waiting.length) detail = photos.waiting.length === 1 ? "Your changes are saved. Sending 1 photo." : `Your changes are saved. Sending ${photos.waiting.length} photos.`;
  if (cloud.status === "conflict" && !cloud.parked.length) detail = "Your changes are saved, but a photo needs a decision.";
  if (cloud.status === "offline" && cloud.pendingCount > 0) detail = `${changesText(cloud.pendingCount)} waiting to sync when you reconnect.`;

  return (
    <>
      <button
        type="button"
        className={`cloud-status-badge cloud-status-${cloud.status}`}
        aria-label={detail}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={detail}
        onClick={() => setOpen(true)}
      >
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 18.5h10.2a4.3 4.3 0 0 0 .6-8.55A6.15 6.15 0 0 0 6.18 8.4 5.1 5.1 0 0 0 7 18.5Z" />
        </svg>
        <span aria-live="polite">{copy.label}</span>
      </button>
      {open && (
        <Modal
          title={copy.label}
          onClose={() => setOpen(false)}
          footer={cloud.status === "saving" && cloud.queuedCount > 0 ? (
            <button className="btn btn-primary" type="button" onClick={() => void cloud.retry()}>Save now</button>
          ) : cloud.status === "error" ? (
            <button className="btn btn-primary" type="button" onClick={() => void cloud.retry()}>Retry</button>
          ) : cloud.status === "connecting" || cloud.status === "synced" || cloud.status === "conflict" ? (
            <button className="btn btn-primary" type="button" onClick={() => void cloud.refresh()}>Check online copy</button>
          ) : cloud.status === "offline" && navigator.onLine ? (
            // Sign-in has not come back by itself. Everything here is saved, so starting again is safe.
            <button className="btn btn-primary" type="button" onClick={() => window.location.reload()}>Reconnect</button>
          ) : undefined}
        >
          <div className="cloud-status-dialog-content">
            <p>{cloud.status === "offline" ? detail : cloud.error ?? detail}</p>
            {cloud.parked.length > 0 && <HeldChanges parked={cloud.parked} />}
            <StuckPhotos />
            {cloud.lastSavedAt && <small>Last saved {new Date(cloud.lastSavedAt).toLocaleString()}</small>}
            {opensOffline && <small>This device can open FairShare without internet. Version {__APP_BUILD__}</small>}
            {opensOffline && <ReceiptReaderSetting />}
            <BackupPanel />
          </div>
        </Modal>
      )}
    </>
  );
}
