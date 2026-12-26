import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useStore } from "../store";
import type { Group } from "../types";
import { ConfirmDialog, TextPromptDialog } from "./Dialog";
import { GroupModal } from "./GroupModal";
import { Modal } from "./Modal";

type LifecycleDialog =
  | { type: "delete" | "close" | "reopen" }
  | { type: "close-unreconciled"; message: string }
  | null;

/** Editing, closing, reopening and deleting a group. Shown only to people who may do that. */
export function GroupSettings({ group }: { group: Group }) {
  const { state, dispatch, session } = useStore();
  const navigate = useNavigate();
  const [editingGroup, setEditingGroup] = useState(false);
  const [lifecycleError, setLifecycleError] = useState("");
  const [lifecycleDialog, setLifecycleDialog] = useState<LifecycleDialog>(null);
  if (!session.capabilities.manageAllGroups) return null;
  const expenseCount = state.expenses.filter((expense) => expense.groupId === group.id).length;
  const settlementCount = state.settlements.filter((settlement) => settlement.groupId === group.id).length;

  function deleteGroup() {
    dispatch({ type: "deleteGroup", groupId: group.id });
    navigate("/");
  }

  function toggleClosed() {
    setLifecycleDialog({ type: group.status === "closed" ? "reopen" : "close" });
  }

  function closeGroup(allowUnreconciled: boolean) {
    try {
      dispatch({ type: "setTripStatus", groupId: group.id, status: "closed", allowUnreconciled });
      setLifecycleError("");
      setLifecycleDialog(null);
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : allowUnreconciled
          ? "This trip could not be closed."
          : "This group could not be closed.";
      if (!allowUnreconciled && /resolve reconciliation/i.test(message)) {
        setLifecycleDialog({ type: "close-unreconciled", message });
        return;
      }
      setLifecycleError(message);
      setLifecycleDialog(null);
    }
  }

  function reopenGroup(reason: string) {
    try {
      dispatch({ type: "setTripStatus", groupId: group.id, status: "open", reason });
      setLifecycleError("");
      setLifecycleDialog(null);
    } catch (error) {
      setLifecycleError(error instanceof Error ? error.message : "This group could not be reopened.");
      setLifecycleDialog(null);
    }
  }

  return (
    <>
      {lifecycleError && <div className="form-error lifecycle-error" role="alert">{lifecycleError}</div>}
      <div className="group-settings">
        <button className="btn btn-secondary" disabled={group.status === "closed"} onClick={() => setEditingGroup(true)}>
          Edit group
        </button>
        <button className="btn btn-secondary" onClick={toggleClosed}>
          {group.status === "closed"
            ? `Reopen ${group.type === "trip" ? "trip" : "group"}`
            : `Close ${group.type === "trip" ? "trip" : "group"}`}
        </button>
        <button className="btn-link-danger" onClick={() => setLifecycleDialog({ type: "delete" })}>
          Delete group
        </button>
      </div>
      {editingGroup && <GroupModal group={group} onClose={() => setEditingGroup(false)} />}
      {lifecycleDialog?.type === "delete" && (
        <DeleteGroupDialog
          name={group.name}
          type={group.type === "trip" ? "trip" : "group"}
          expenseCount={expenseCount}
          settlementCount={settlementCount}
          onCancel={() => setLifecycleDialog(null)}
          onConfirm={deleteGroup}
        />
      )}
      {lifecycleDialog?.type === "close" && (
        <ConfirmDialog
          title={`Close this ${group.type === "trip" ? "trip" : "group"}?`}
          description={group.type === "trip"
            ? "Confirm repayments are settled before closing. If reconciliation still has open items, you will be asked before they are locked."
            : "Its ledger will become read-only until the group is reopened."}
          confirmLabel={`Close ${group.type === "trip" ? "trip" : "group"}`}
          onCancel={() => setLifecycleDialog(null)}
          onConfirm={() => closeGroup(false)}
        />
      )}
      {lifecycleDialog?.type === "close-unreconciled" && (
        <ConfirmDialog
          title="Close with unfinished reconciliation?"
          description="This trip still has unfinished reconciliation items. Closing it will lock them until you reopen the trip."
          confirmLabel="Close anyway"
          tone="danger"
          onCancel={() => {
            setLifecycleError(lifecycleDialog.message);
            setLifecycleDialog(null);
          }}
          onConfirm={() => closeGroup(true)}
        />
      )}
      {lifecycleDialog?.type === "reopen" && (
        <TextPromptDialog
          title={`Reopen this ${group.type === "trip" ? "trip" : "group"}`}
          description="Add a reason for the activity history before making the ledger editable again."
          label="Reason for reopening"
          confirmLabel="Reopen"
          onCancel={() => setLifecycleDialog(null)}
          onConfirm={reopenGroup}
        />
      )}
    </>
  );
}

function DeleteGroupDialog({
  name,
  type,
  expenseCount,
  settlementCount,
  onCancel,
  onConfirm,
}: {
  name: string;
  type: "trip" | "group";
  expenseCount: number;
  settlementCount: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [confirmation, setConfirmation] = useState("");
  const confirmationInput = useRef<HTMLInputElement>(null);
  const title = `Permanently delete ${type}?`;
  return (
    <Modal
      title={title}
      description={`This permanently deletes “${name}”, its ${expenseCount} expense${expenseCount === 1 ? "" : "s"}, ${settlementCount} payment${settlementCount === 1 ? "" : "s"}, and reconciliation links to those expenses. This cannot be undone. Close the ${type} to keep its history.`}
      tone="danger"
      onClose={onCancel}
      initialFocusRef={confirmationInput}
      footer={(
        <>
          <button className="btn btn-secondary" type="button" onClick={onCancel}>Cancel</button>
          <button className="btn btn-danger" type="button" onClick={onConfirm} disabled={confirmation !== name}>
            Permanently delete {type}
          </button>
        </>
      )}
    >
      <label className="field">
        <span>Type <strong>{name}</strong> to confirm</span>
        <input ref={confirmationInput} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" />
      </label>
    </Modal>
  );
}
