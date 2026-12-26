import { useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { Group, GroupType } from "../types";
import { NO_CHANGE_ID } from "../domain";
import { uid, useStore } from "../store";
import { copiedItems } from "../tripTemplate";
import { Modal } from "./Modal";
import { Avatar } from "./Avatar";
import { DestinationIcon, GroupIcon } from "./Icons";
import { DatePicker } from "./DatePicker";
import { DESTINATION_MOTIFS, motifForGroup, type DestinationMotif } from "../utils/destinations";

const GROUP_TYPES: { id: GroupType; label: string }[] = [
  { id: "trip", label: "Trip" },
  { id: "home", label: "Home" },
  { id: "couple", label: "Couple" },
  { id: "other", label: "Other" },
];

export const GROUP_ICONS: Record<GroupType, JSX.Element> = {
  trip: <GroupIcon type="trip" />,
  home: <GroupIcon type="home" />,
  couple: <GroupIcon type="couple" />,
  other: <GroupIcon type="other" />,
};

/** Create a new group, or edit an existing one when `group` is provided. */
export function GroupModal({ onClose, group, like }: { onClose: () => void; group?: Group; /** Start from the places and to-dos of an earlier trip. */ like?: Group }) {
  const { state, dispatch, currentPersonId } = useStore();
  const fieldId = useId();
  const navigate = useNavigate();
  const [name, setName] = useState(group?.name ?? "");
  const [type, setType] = useState<GroupType>(group?.type ?? like?.type ?? "trip");
  const [icon, setIcon] = useState<DestinationMotif | undefined>(group?.icon);
  const [memberIds, setMemberIds] = useState<Set<string>>(
    () => new Set(group?.memberIds ?? like?.memberIds ?? [currentPersonId]),
  );
  const [simplify, setSimplify] = useState(group?.simplifyDebts ?? true);
  const [startDate, setStartDate] = useState(group?.startDate ?? "");
  const [endDate, setEndDate] = useState(group?.endDate ?? "");
  // The version these fields were filled from, even if a refresh arrives while this is open.
  const [openedOn] = useState(group ? group.lastChangeId ?? NO_CHANGE_ID : undefined);
  const [error, setError] = useState("");

  function toggleMember(id: string) {
    setMemberIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function save() {
    if (!name.trim()) return setError("Enter a group name.");
    if (memberIds.size < 2) return setError("Add at least one friend to the group.");
    if (type === "trip" && startDate && endDate && endDate < startDate) {
      return setError("End date cannot be before the start date.");
    }
    const record: Group = {
      id: group?.id ?? uid(),
      name: name.trim(),
      type,
      memberIds: state.people.map((p) => p.id).filter((id) => memberIds.has(id)),
      createdAt: group?.createdAt ?? Date.now(),
      simplifyDebts: simplify,
      status: group?.status ?? "open",
      closedAt: group?.closedAt,
      startDate: type === "trip" ? startDate || undefined : undefined,
      endDate: type === "trip" ? endDate || undefined : undefined,
      createdBy: group?.createdBy,
      icon,
      lastChangeId: openedOn,
    };
    try {
      dispatch(group ? { type: "updateGroup", group: record } : { type: "addGroup", group: record });
      if (like) {
        const items = copiedItems((state.tripItems ?? []).filter((item) => item.groupId === like.id), record.id, uid);
        for (let start = 0; start < items.length; start += 50) dispatch({ type: "addTripItems", items: items.slice(start, start + 50) });
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "This group could not be saved.");
      return;
    }
    onClose();
    if (!group) navigate(`/groups/${record.id}`);
  }

  return (
    <Modal
      title={group ? "Group settings" : "Create a group"}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save}>
            {group ? "Save" : "Create group"}
          </button>
        </>
      }
    >
      {error && <div className="form-error" role="alert">{error}</div>}
      {like && <p>Starts with the places and to-do list from {like.name}. No costs, dates, stays or votes come along.</p>}
      <div className="field">
        <label htmlFor={`${fieldId}-name`}>Group name</label>
        <input
          id={`${fieldId}-name`}
          type="text"
          value={name}
          placeholder="e.g. Summer road trip"
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </div>
      {type === "trip" && (
        <div className="field-pair group-date-pair" role="group" aria-label="Trip dates">
          <div className="field">
            <label htmlFor={`${fieldId}-start`}>Start date</label>
            <DatePicker
              id={`${fieldId}-start`}
              value={startDate}
              onChange={setStartDate}
              max={endDate || undefined}
              placeholder="Choose start date"
              dialogLabel="Choose trip start date"
              clearable
              inline
            />
          </div>
          <div className="field">
            <label htmlFor={`${fieldId}-end`}>End date</label>
            <DatePicker
              id={`${fieldId}-end`}
              value={endDate}
              onChange={setEndDate}
              min={startDate || undefined}
              placeholder="Choose end date"
              dialogLabel="Choose trip end date"
              clearable
              inline
            />
          </div>
        </div>
      )}
      <div className="field">
        <span className="field-label" id={`${fieldId}-type`}>Type</span>
        <div className="group-type-row" role="group" aria-labelledby={`${fieldId}-type`}>
          {GROUP_TYPES.map((t) => (
            <button
              key={t.id}
              type="button"
              className={type === t.id ? "on" : ""}
              aria-pressed={type === t.id}
              onClick={() => setType(t.id)}
            >
              <GroupIcon type={t.id} size={17} /> {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span className="field-label" id={`${fieldId}-icon`}>Icon</span>
        <div className="chip-row" role="group" aria-labelledby={`${fieldId}-icon`}>
          <button
            type="button"
            className={`chip ${!icon ? "on" : ""}`}
            aria-pressed={!icon}
            onClick={() => setIcon(undefined)}
          >
            {motifForGroup(name) ? <DestinationIcon motif={motifForGroup(name)!} size={16} /> : <GroupIcon type={type} size={16} />} Auto
          </button>
          {DESTINATION_MOTIFS.map((motif) => (
            <button
              key={motif}
              type="button"
              className={`chip ${icon === motif ? "on" : ""}`}
              aria-pressed={icon === motif}
              onClick={() => setIcon(motif)}
            >
              <DestinationIcon motif={motif} size={16} />
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span className="field-label" id={`${fieldId}-members`}>Members</span>
        <div className="chip-row" role="group" aria-labelledby={`${fieldId}-members`}>
          {state.people.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`chip ${memberIds.has(p.id) ? "on" : ""}`}
              aria-pressed={memberIds.has(p.id)}
              aria-disabled={p.id === currentPersonId}
              onClick={() => p.id !== currentPersonId && toggleMember(p.id)}
            >
              <Avatar person={p} size={18} /> {p.name}
            </button>
          ))}
        </div>
      </div>
      <label className="toggle-line">
        <input
          type="checkbox"
          checked={simplify}
          onChange={(e) => setSimplify(e.target.checked)}
        />
        Simplify group debts (combine debts to minimize total payments)
      </label>
    </Modal>
  );
}
