import { useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { usualTasks } from "../checklist";
import { askGoogle, mayAskGoogle } from "../assist";
import { Avatar } from "../components/Avatar";
import { DeferredAddExpenseModal } from "../components/DeferredAddExpenseModal";
import { DeferredMap } from "../components/DeferredMap";
import { ConfirmDialog } from "../components/Dialog";
import { CategoryIcon } from "../components/Icons";
import { Modal } from "../components/Modal";
import { SaveMapArea } from "../components/SaveMapArea";
import { OpenLink, StayCard } from "../components/StayCard";
import { TripItemForm } from "../components/TripItemForm";
import { pinsFor, WIDE } from "../mapPins";
import { distanceKm, distanceText, type Spot } from "../mapArea";
import { uid, useStore } from "../store";
import { tripLink } from "../tripViews";
import type { Group, TripItem, TripItemKind, TripMark } from "../types";
import { normalizeExpenseCategory } from "../utils/categories";
import { monthDay, today } from "../utils/dates";
import { formatMoney } from "../utils/money";
import { linkSource, mapLink, readSharedLink, type SharedLink } from "../utils/sharedLink";

type Open =
  | { what: "form"; kind: Exclude<TripItemKind, "cash">; item?: TripItem; start?: SharedLink }
  | { what: "place" | "cost" | "remove"; id: string }
  | null;

export function PlacesView({ group }: { group: Group }) {
  const { state, dispatch, peopleById, currentPersonId, session, getToken } = useStore();
  const closed = group.status === "closed";
  const member = group.memberIds.includes(currentPersonId);
  const canMark = member && !closed;

  // Something shared to the app, or a link typed as a cost, opens its form once.
  const location = useLocation();
  const navigate = useNavigate();
  const shared = (location.state as { shared?: unknown } | null)?.shared;
  const [seenShare, setSeenShare] = useState<unknown>(null);
  const [open, setOpen] = useState<Open>(() => {
    const id = new URLSearchParams(location.search).get("open");
    return id ? { what: "place", id } : null;
  });
  if (typeof shared === "string" && shared !== seenShare && !closed) {
    setSeenShare(shared);
    const start = readSharedLink(shared);
    if (start) setOpen({ what: "form", kind: start.kind, start });
  }
  const close = () => {
    setOpen(null);
    // Coming back to this page must not ask again.
    if (shared) { navigate(`${location.pathname}${location.search}`, { replace: true, state: null }); setSeenShare(null); }
  };

  const [line, setLine] = useState("");
  const [showMap, setShowMap] = useState(() => window.matchMedia?.(WIDE).matches ?? false);
  const input = useRef<HTMLInputElement>(null);

  const items = useMemo(() => (state.tripItems ?? []).filter((item) => item.groupId === group.id && item.kind !== "cash"), [group.id, state.tripItems]);
  const stays = useMemo(() => items.filter((item) => item.kind === "stay").sort((a, b) => (a.date ?? "9").localeCompare(b.date ?? "9")), [items]);
  const places = useMemo(() => items.filter((item) => item.kind === "place").sort((a, b) => b.votes.length - a.votes.length || b.createdAt - a.createdAt), [items]);
  const wanted = places.filter((place) => !place.doneBy.length);
  const been = places.filter((place) => place.doneBy.length);
  const onMap = [...stays, ...places].filter((item) => item.lat != null && item.lng != null);
  const [me, setMe] = useState<Spot | null>(null);
  const [finding, setFinding] = useState<"" | "looking" | string>("");
  const away = (item: TripItem) => (me && item.lat != null && item.lng != null ? distanceKm(me, { lat: item.lat, lng: item.lng }) : null);
  const byDistance = (list: TripItem[]) => (me ? [...list].sort((a, b) => (away(a) ?? Infinity) - (away(b) ?? Infinity)) : list);
  // Asked for only on this tap, kept only while this page is open, and sent nowhere.
  function findMe() {
    if (me) return setMe(null);
    setFinding("looking");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => { setMe({ lat: coords.latitude, lng: coords.longitude }); setFinding(""); },
      ({ code }) => setFinding(code === 1 ? "Your phone keeps your location from FairShare. You can allow it in your phone's settings." : "Your phone could not find where you are. Try again outside."),
      { timeout: 15_000, maximumAge: 60_000 },
    );
  }
  const near = onMap[0] && { lat: onMap[0].lat!, lng: onMap[0].lng! };
  const selected = open && "id" in open ? items.find((item) => item.id === open.id) : undefined;

  const mark = (item: TripItem, kind: TripMark["mark"]) => {
    const on = !(kind === "vote" ? item.votes : item.doneBy).includes(currentPersonId);
    dispatch({ type: "setTripMarks", groupId: group.id, marks: [{ itemId: item.id, mark: kind, on }] });
  };

  function start(text: string) {
    const read = readSharedLink(text);
    if (!read) return input.current?.focus();
    setLine("");
    setOpen({ what: "form", kind: read.kind, start: read });
  }

  const [picture, setPicture] = useState<"" | "reading" | string>("");
  const asksGoogle = session.capabilities.readPictures && getToken && mayAskGoogle(session.accountId);
  async function readScreenshot(file: File | undefined) {
    if (!file || !getToken) return;
    setPicture("reading");
    try {
      const { prepareReceiptImage } = await import("../receiptOcr");
      const { place } = await askGoogle("place", (await prepareReceiptImage(file)).blob, getToken);
      setPicture(place ? "" : "No place is named in that picture. Type it above instead.");
      if (place) setOpen({ what: "form", kind: "place", start: { kind: "place", ...place } });
    } catch (reason) {
      setPicture(reason instanceof Error && navigator.onLine ? reason.message : "Reading a screenshot needs internet.");
    }
  }

  async function paste() {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) return start(text);
    } catch {
      // Not allowed here: the box still takes a normal paste.
    }
    input.current?.focus();
  }

  const row = (place: TripItem) => {
    const source = place.url ? linkSource(place.url) : "";
    const votes = place.votes.map((id) => peopleById.get(id)).filter(Boolean);
    const mine = place.votes.includes(currentPersonId);
    const day = place.date && Object.values(monthDay(place.date)).join(" ");
    return (
      <li key={place.id}>
        <button type="button" className="place-open" aria-haspopup="dialog" onClick={() => setOpen({ what: "place", id: place.id })}>
          <span className={`activity-icon activity-icon-${place.category ?? "other"}`}><CategoryIcon category={place.category ?? "other"} size={22} /></span>
          <span className="trip-what">
            <strong>{place.title}</strong>
            <small>{[away(place) !== null && distanceText(away(place)!), day, source, place.address].filter(Boolean).join(" · ") || `Added by ${place.createdBy === currentPersonId ? "you" : peopleById.get(place.createdBy)?.name ?? "someone"}`}</small>
          </span>
          {votes.length > 0 && <span className="place-faces" aria-hidden="true">{votes.slice(0, 3).map((person) => <Avatar key={person!.id} person={person} size={26} />)}</span>}
        </button>
        <button type="button" className="place-vote" aria-pressed={mine} aria-label={`I want to go to ${place.title}, ${place.votes.length} ${place.votes.length === 1 ? "person does" : "people do"}`} disabled={!canMark} onClick={() => mark(place, "vote")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-8-4.6-8-10.2A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 8 2.5C20 15.4 12 20 12 20Z" /></svg>
          <span>{place.votes.length}</span>
        </button>
      </li>
    );
  };

  return (
    <>
      <h2 className="trip-title">Places</h2>
      {!closed && (
        <form className="places-add" onSubmit={(event: FormEvent) => { event.preventDefault(); start(line); }}>
          <label className="sr-only" htmlFor="places-line">Paste a link, or type a place</label>
          <input id="places-line" ref={input} type="text" value={line} maxLength={4_000} autoComplete="off" enterKeyHint="go" placeholder="Paste a link, or type a place" onChange={(event) => setLine(event.target.value)} />
          {line.trim() || !navigator.clipboard?.readText
            ? <button type="submit" className="btn btn-primary" disabled={!line.trim()}>Add</button>
            : <button type="button" className="btn btn-primary" onClick={() => void paste()}>Paste</button>}
        </form>
      )}
      {!closed && asksGoogle && (
        <div className="places-picture">
          <label className="btn btn-secondary receipt-picker">{picture === "reading" ? "Reading…" : "From a screenshot"}<input type="file" accept="image/*" disabled={picture === "reading"} onChange={(event) => { void readScreenshot(event.target.files?.[0]); event.target.value = ""; }} /></label>
          {picture && picture !== "reading" && <p role="alert">{picture}</p>}
        </div>
      )}
      {!closed && items.every((item) => item.kind === "task") && (
        <p className="places-hint">Airbnb and Booking links become a stay. Google Maps, TikTok and Instagram links become a place everyone can vote on.</p>
      )}

      {onMap.length > 0 && (
        <div className="places-tools">
          <button type="button" className="btn btn-secondary places-toggle" aria-expanded={showMap} onClick={() => setShowMap(!showMap)}>{showMap ? "Hide the map" : `Show ${onMap.length} on the map`}</button>
          {"geolocation" in navigator && <button type="button" className="btn btn-secondary" aria-pressed={me !== null} disabled={finding === "looking"} onClick={findMe}>{finding === "looking" ? "Finding you…" : "Near me"}</button>}
        </div>
      )}
      {finding && finding !== "looking" && <p role="alert">{finding}</p>}
      {showMap && onMap.length > 0 && (
        <>
          <DeferredMap
            me={me ?? undefined}
            pins={pinsFor(onMap)}
            onPin={(id) => {
              const item = items.find((entry) => entry.id === id);
              if (item) setOpen({ what: "place", id });
            }}
          />
          <SaveMapArea key={group.id} groupId={group.id} spots={onMap.map((item) => ({ lat: item.lat!, lng: item.lng! }))} />
          {onMap.length < stays.length + places.length && <p className="places-hint">{stays.length + places.length - onMap.length} more without a pin. Edit one to find it on the map.</p>}
        </>
      )}

      {stays.length > 0 && (
        <section aria-labelledby="stays-title">
          <div className="trip-heading"><h2 id="stays-title">{stays.length === 1 ? "Your stay" : "Your stays"}</h2></div>
          <ul className="stay-list">
            {stays.map((stay) => <StayCard key={stay.id} group={group} stay={stay} readOnly={closed} onEdit={() => setOpen({ what: "form", kind: "stay", item: stay })} onCost={() => setOpen({ what: "cost", id: stay.id })} />)}
          </ul>
        </section>
      )}

      {wanted.length > 0 && (
        <section aria-labelledby="wanted-title">
          <div className="trip-heading"><h2 id="wanted-title">Want to go</h2></div>
          <ul className="place-list">{byDistance(wanted).map(row)}</ul>
        </section>
      )}
      {been.length > 0 && (
        <section aria-labelledby="been-title">
          <div className="trip-heading"><h2 id="been-title">Been there</h2></div>
          <ul className="place-list">{byDistance(been).map(row)}</ul>
        </section>
      )}

      <Checklist
        group={group}
        tasks={items.filter((item) => item.kind === "task").sort((a, b) => a.createdAt - b.createdAt)}
        canMark={canMark}
        onMark={(task) => mark(task, "done")}
        onAdd={(tasks) => dispatch({ type: "addTripItems", items: tasks })}
        onOpen={(task) => setOpen({ what: "place", id: task.id })}
      />

      {open?.what === "form" && <TripItemForm key={open.item?.id ?? "new"} group={group} kind={open.kind} item={open.item} start={open.start} near={near} onClose={close} />}
      {open?.what === "place" && selected && (
        <ItemSheet
          group={group} item={selected} canMark={canMark} readOnly={closed}
          onMark={(kind) => mark(selected, kind)}
          onEdit={() => setOpen({ what: "form", kind: selected.kind === "cash" ? "place" : selected.kind, item: selected })}
          onCost={() => setOpen({ what: "cost", id: selected.id })}
          onRemove={() => setOpen({ what: "remove", id: selected.id })}
          onClose={close}
        />
      )}
      {open?.what === "remove" && selected && (
        <ConfirmDialog
          title={`Remove “${selected.title}”?`}
          description={selected.kind === "task" ? "It goes for everyone, with everyone's ticks." : "It goes for everyone, with its votes and notes. A cost made from it stays."}
          confirmLabel="Remove"
          tone="danger"
          onCancel={() => setOpen({ what: "place", id: selected.id })}
          onConfirm={() => { close(); dispatch({ type: "deleteTripItem", itemId: selected.id }); }}
        />
      )}
      {open?.what === "cost" && selected && (
        <DeferredAddExpenseModal
          groupId={group.id}
          start={{
            tripItemId: selected.id,
            description: selected.title,
            category: selected.kind === "stay" ? "lodging" : normalizeExpenseCategory(selected.category ?? "other", selected.title),
            amountMinor: selected.priceMinor,
            currency: selected.currency,
          }}
          onClose={close}
        />
      )}
    </>
  );
}

function ItemSheet({ group, item, canMark, readOnly, onMark, onEdit, onCost, onRemove, onClose }: {
  group: Group; item: TripItem; canMark: boolean; readOnly: boolean;
  onMark: (kind: TripMark["mark"]) => void; onEdit: () => void; onCost: () => void; onRemove: () => void; onClose: () => void;
}) {
  const { state, peopleById, currentPersonId } = useStore();
  const task = item.kind === "task";
  const nameOf = (id: string) => (id === currentPersonId ? "You" : peopleById.get(id)?.name ?? "Someone");
  const names = (ids: string[]) => ids.map(nameOf).join(", ");
  const costs = state.expenses.filter((expense) => expense.tripItemId === item.id && expense.groupId === group.id);
  const been = item.doneBy.includes(currentPersonId);
  const left = group.memberIds.filter((id) => !item.doneBy.includes(id));
  return (
    <Modal title={item.title} variant="sheet" onClose={onClose}>
      <div className="place-sheet">
        {item.address && <p>{item.address}</p>}
        {item.notes && <p className="stay-notes">{item.notes}</p>}
        {item.kind === "place" && <p>{item.votes.length ? <><strong>Want to go:</strong> {names(item.votes)}</> : "Nobody has voted for this yet."}</p>}
        {item.kind === "place" && item.doneBy.length > 0 && <p><strong>Been:</strong> {names(item.doneBy)}</p>}
        {task && <p>{left.length ? <><strong>Still to do it:</strong> {names(left)}</> : "Everyone is ready."}</p>}
        <div className="stay-actions">
          <OpenLink url={item.url} />
          {!task && <a className="btn btn-secondary" href={mapLink(item)} target="_blank" rel="noopener noreferrer">Directions</a>}
          {item.kind === "place" && canMark && <button type="button" className="btn btn-secondary" aria-pressed={been} onClick={() => onMark("done")}>{been ? "✓ We went" : "We went"}</button>}
          {!task && !readOnly && <button type="button" className="btn btn-primary" onClick={onCost}>Add a cost</button>}
        </div>
        {costs.length > 0 && (
          <ul className="place-costs" aria-label="Costs from here">
            {costs.map((cost) => <li key={cost.id}><Link to={tripLink(group.id, "costs", cost.id)}><span>{cost.description}</span><strong>{formatMoney(cost.amount, cost.homeCurrency)}</strong></Link></li>)}
          </ul>
        )}
        {!readOnly && <div className="place-manage"><button type="button" className="btn btn-secondary" onClick={onEdit}>Edit</button><button type="button" className="btn-link-danger" onClick={onRemove}>Remove</button></div>}
      </div>
    </Modal>
  );
}

function Checklist({ group, tasks, canMark, onMark, onAdd, onOpen }: {
  group: Group; tasks: TripItem[]; canMark: boolean;
  onMark: (task: TripItem) => void; onAdd: (tasks: TripItem[]) => void; onOpen: (task: TripItem) => void;
}) {
  const { currentPersonId, peopleById } = useStore();
  const [text, setText] = useState("");
  const readOnly = group.status === "closed";
  // Once the trip is under way an empty list has nothing left to offer.
  if (!tasks.length && (readOnly || Boolean(group.endDate && group.endDate < today()))) return null;
  const people = group.memberIds.length;
  const task = (title: string, extra: Partial<TripItem> = {}): TripItem => ({
    id: uid(), groupId: group.id, kind: "task", title, votes: [], doneBy: [], createdBy: currentPersonId, createdAt: Date.now(), ...extra,
  });
  return (
    <section aria-labelledby="ready-title">
      <div className="trip-heading"><h2 id="ready-title">Before you go</h2></div>
      {!tasks.length && (
        <div className="trip-empty">
          <p>Passport, visa, insurance, adapter. Each person ticks their own.</p>
          <button type="button" className="btn btn-primary" onClick={() => onAdd(usualTasks(group).map(({ title, ...extra }) => task(title, extra)))}>Add the usual list</button>
        </div>
      )}
      <ul className="task-list">
        {tasks.map((item) => {
          const done = item.doneBy.includes(currentPersonId);
          return (
            <li key={item.id}>
              <label>
                <input type="checkbox" checked={done} disabled={!canMark} onChange={() => onMark(item)} />
                <span className="trip-what"><strong>{item.title}</strong><small>{item.doneBy.length === people ? "Everyone is ready" : `${item.doneBy.length} of ${people} ready`}</small></span>
              </label>
              <button type="button" className="task-more" aria-haspopup="dialog" onClick={() => onOpen(item)}>
                <span className="place-faces" aria-hidden="true">{item.doneBy.slice(0, 3).map((id) => <Avatar key={id} person={peopleById.get(id)} size={26} />)}</span>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                <span className="sr-only">Details of {item.title}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {!readOnly && (
        <form className="places-add" onSubmit={(event) => { event.preventDefault(); if (!text.trim()) return; onAdd([task(text.trim())]); setText(""); }}>
          <label className="sr-only" htmlFor="task-line">Add something to do</label>
          <input id="task-line" type="text" value={text} maxLength={200} autoComplete="off" enterKeyHint="done" placeholder="Add something to do" onChange={(event) => setText(event.target.value)} />
          <button type="submit" className="btn btn-secondary" disabled={!text.trim()}>Add</button>
        </form>
      )}
    </section>
  );
}
