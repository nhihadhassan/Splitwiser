import { useState } from "react";
import { useAppShell } from "../appShell";
import { itemFor, targetOf } from "../domain";
import { familyOf, type ParkedChange } from "../offline";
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
  const label = command.label ?? "Unsaved change";
  const current = itemFor(state, mutation) as { description?: string; name?: string; amount?: number; homeCurrency?: string } | undefined;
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
  const canAddBack = mutation.type === "updateExpense" || mutation.type === "updateGroup";

  return (
    <li className="held-change">
      <strong>{label}</strong>
      {clash ? (
        <>
          <p>Someone else changed this. Keep yours or theirs?</p>
          {current && <p className="held-change-note">Theirs: {current.description ?? current.name ?? "a payment"}{current.amount != null && `, ${formatMoney(current.amount, current.homeCurrency)}`}</p>}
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

export function CloudStatusBadge() {
  const { cloud } = useStore();
  const { opensOffline } = useAppShell();
  const [open, setOpen] = useState(false);
  const copy = STATUS_COPY[cloud.status];
  let detail = copy.detail;
  if (cloud.status === "saving" && cloud.queuedCount > 0) detail = `Saving ${changesText(cloud.queuedCount)} online.`;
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
            {cloud.lastSavedAt && <small>Last saved {new Date(cloud.lastSavedAt).toLocaleString()}</small>}
            {opensOffline && <small>This device can open FairShare without internet. Version {__APP_BUILD__}</small>}
            <BackupPanel />
          </div>
        </Modal>
      )}
    </>
  );
}
