import { useId, useState, type FormEvent } from "react";
import { searchPlaces, type FoundPlace } from "../placeSearch";
import { uid, useStore } from "../store";
import type { ExpenseCategory, Group, TripItem, TripItemKind } from "../types";
import { CATEGORY_META, guessCategory } from "../utils/categories";
import { currencyLabel, ENTRY_CURRENCIES, groupCurrency } from "../utils/currency";
import { nightsBetween } from "../utils/dates";
import { centsToInput, parseMoney } from "../utils/money";
import { linkSource, readSharedLink, type SharedLink } from "../utils/sharedLink";
import { isWebLink } from "../utils/webLink";
import { DatePicker } from "./DatePicker";
import { DeferredMap } from "./DeferredMap";
import { CategoryIcon } from "./Icons";
import { Modal } from "./Modal";

export const PLACE_CATEGORIES: ExpenseCategory[] = ["food", "drinks", "sightseeing", "activities", "shopping", "other"];

const TITLES: Record<Exclude<TripItemKind, "cash">, string> = { stay: "stay", place: "place", task: "thing to do" };

/** Shows everything understood from a link before it is saved. Nothing is fetched from the link. */
export function TripItemForm({ group, item, start, kind: firstKind, near, onClose }: {
  group: Group;
  /** Editing this one. */
  item?: TripItem;
  start?: SharedLink;
  kind: Exclude<TripItemKind, "cash">;
  /** Where the rest of the trip is, to search nearby first. */
  near?: { lat: number; lng: number };
  onClose: () => void;
}) {
  const { state, dispatch, currentPersonId } = useStore();
  const id = useId();
  const [kind, setKind] = useState(firstKind);
  const [title, setTitle] = useState(item?.title ?? start?.title ?? "");
  const [link, setLink] = useState(item?.url ?? start?.url ?? "");
  const [address, setAddress] = useState(item?.address ?? start?.address ?? "");
  const [notes, setNotes] = useState(item?.notes ?? "");
  const [date, setDate] = useState(item?.date ?? start?.date ?? "");
  const [endDate, setEndDate] = useState(item?.endDate ?? start?.endDate ?? "");
  const [price, setPrice] = useState(item?.priceMinor ? centsToInput(item.priceMinor) : "");
  const [currency, setCurrency] = useState(item?.currency ?? groupCurrency(state.defaultCurrency, group));
  const [chosen, setChosen] = useState<ExpenseCategory | null>(item?.category ?? start?.category ?? null);
  const [spot, setSpot] = useState(() => {
    const from = item ?? start;
    return from?.lat != null && from.lng != null ? { lat: from.lat, lng: from.lng } : null;
  });
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState("");

  const guessed = guessCategory(title);
  const category = chosen ?? (PLACE_CATEGORIES.includes(guessed) ? guessed : "other");
  const stay = kind === "stay";
  const currencies = [...new Set([currency, groupCurrency(state.defaultCurrency, group), ...ENTRY_CURRENCIES])];
  const nights = nightsBetween(date, endDate);

  function save(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return setError("Give it a name.");
    const url = link.trim() ? readSharedLink(link)?.url : undefined;
    if (link.trim() && !url) return setError("That link does not look right. Copy it again, or leave it empty.");
    if (stay && date && endDate && endDate <= date) return setError("Check-out must be after check-in.");
    const priceMinor = stay && price.trim() ? parseMoney(price) : undefined;
    if (priceMinor !== undefined && !(Number.isSafeInteger(priceMinor) && priceMinor > 0)) return setError("Enter the price as a number, like 1,250.00.");
    const saved: TripItem = {
      id: item?.id ?? uid(),
      groupId: group.id,
      kind,
      title: title.trim(),
      url,
      address: address.trim() || undefined,
      notes: notes.trim() || undefined,
      category: kind === "place" ? category : undefined,
      date: date || undefined,
      endDate: stay ? endDate || undefined : undefined,
      priceMinor,
      currency: priceMinor === undefined ? undefined : currency,
      ...spot,
      votes: item?.votes ?? [],
      doneBy: item?.doneBy ?? [],
      createdBy: item?.createdBy ?? currentPersonId,
      createdAt: item?.createdAt ?? Date.now(),
      lastChangeId: item?.lastChangeId,
    };
    try {
      dispatch(item ? { type: "updateTripItem", item: saved } : { type: "addTripItems", items: [saved] });
    } catch (reason) {
      return setError(reason instanceof Error ? reason.message : "This could not be saved.");
    }
    onClose();
  }

  if (choosing) {
    return <ChooseSpot query={[title, address].filter(Boolean).join(" ")} start={spot ?? undefined} near={near} onClose={() => setChoosing(false)} onChoose={(position, found) => {
      setSpot(position);
      if (found && !title.trim()) setTitle(found.title);
      if (found && !address.trim()) setAddress(found.address);
      setChoosing(false);
    }} />;
  }

  const source = isWebLink(link) ? linkSource(link) : "";
  return (
    <Modal
      title={`${item ? "Edit" : "Add a"} ${TITLES[kind]}`}
      variant="sheet"
      closeOnBackdrop={false}
      onClose={onClose}
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button type="submit" form={id} className="btn btn-primary">Save</button></>}
    >
      <form id={id} className="trip-item-form" onSubmit={save}>
        {!item && kind !== "task" && (
          <div className="quick-action-row" role="group" aria-label="What is it?">
            <button type="button" className={`chip ${stay ? "" : "on"}`} aria-pressed={!stay} onClick={() => setKind("place")}>Somewhere to go</button>
            <button type="button" className={`chip ${stay ? "on" : ""}`} aria-pressed={stay} onClick={() => setKind("stay")}>Somewhere to stay</button>
          </div>
        )}
        <div className="field">
          <label htmlFor={`${id}-title`}>Name</label>
          <input id={`${id}-title`} type="text" value={title} maxLength={200} autoComplete="off" placeholder={stay ? "Loft near the beach" : kind === "task" ? "Travel insurance" : "Sunset viewpoint"} onChange={(event) => setTitle(event.target.value)} autoFocus={!title} />
        </div>
        {kind === "place" && (
          <div className="field">
            <span className="field-label" id={`${id}-category`}>What kind of place?</span>
            <div className="quick-action-row" role="group" aria-labelledby={`${id}-category`}>
              {PLACE_CATEGORIES.map((option) => <button key={option} type="button" className={`chip ${category === option ? "on" : ""}`} aria-pressed={category === option} onClick={() => setChosen(option)}><CategoryIcon category={option} size={18} /> {CATEGORY_META[option].label}</button>)}
            </div>
          </div>
        )}
        {stay && (
          <>
            <div className="field-pair">
              <div className="field">
                <label htmlFor={`${id}-in`}>Check-in</label>
                <DatePicker id={`${id}-in`} value={date} onChange={(value) => { setDate(value); if (endDate && endDate <= value) setEndDate(""); }} placeholder="Pick a day" dialogLabel="Choose check-in" clearable inline />
              </div>
              <div className="field">
                <label htmlFor={`${id}-out`}>Check-out</label>
                <DatePicker id={`${id}-out`} value={endDate} min={date || undefined} onChange={setEndDate} placeholder="Pick a day" dialogLabel="Choose check-out" clearable inline />
              </div>
            </div>
            {nights > 0 && <p className="quick-hint">{nights} {nights === 1 ? "night" : "nights"}</p>}
            <div className="field-pair trip-item-price">
              <div className="field">
                <label htmlFor={`${id}-price`}>Total price</label>
                <input id={`${id}-price`} type="text" inputMode="decimal" value={price} placeholder="0.00" autoComplete="off" onChange={(event) => setPrice(event.target.value)} />
              </div>
              <div className="field">
                <label htmlFor={`${id}-currency`}>Currency</label>
                <select id={`${id}-currency`} value={currency} onChange={(event) => setCurrency(event.target.value)}>{currencies.map((code) => <option key={code} value={code}>{currencyLabel(code)}</option>)}</select>
              </div>
            </div>
          </>
        )}
        <div className="field">
          <label htmlFor={`${id}-link`}>Link{source && ` · ${source}`}</label>
          <input id={`${id}-link`} type="text" inputMode="url" value={link} autoComplete="off" autoCapitalize="none" placeholder="Optional" onChange={(event) => setLink(event.target.value)} />
        </div>
        {kind !== "task" && (
          <>
            <div className="field">
              <label htmlFor={`${id}-address`}>Address</label>
              <input id={`${id}-address`} type="text" value={address} maxLength={300} autoComplete="off" placeholder="Optional" onChange={(event) => setAddress(event.target.value)} />
            </div>
            <div className="trip-item-spot">
              <button type="button" className="btn btn-secondary" onClick={() => setChoosing(true)}>{spot ? "Move the pin" : "Find it on the map"}</button>
              {spot && <button type="button" className="link-button" onClick={() => setSpot(null)}>Remove the pin</button>}
              {spot && <span role="status">On the map</span>}
            </div>
          </>
        )}
        <div className="field">
          <label htmlFor={`${id}-notes`}>{stay ? "Check-in notes" : "Notes"}</label>
          <textarea id={`${id}-notes`} rows={3} value={notes} maxLength={2_000} placeholder={stay ? "Who meets us, what time, Wi-Fi" : "Optional"} onChange={(event) => setNotes(event.target.value)} />
        </div>
        <p className="quick-hint">Everyone in {group.name} can see and change this.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}

function ChooseSpot({ query: firstQuery, start, near, onChoose, onClose }: {
  query: string;
  start?: { lat: number; lng: number };
  near?: { lat: number; lng: number };
  onChoose: (position: { lat: number; lng: number }, found?: FoundPlace) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [query, setQuery] = useState(firstQuery);
  const [found, setFound] = useState<FoundPlace[] | null>(null);
  const [picked, setPicked] = useState<FoundPlace>();
  const [center, setCenter] = useState(start);
  // Only a new answer moves the map; dragging it must not feed back.
  const [view, setView] = useState(start ?? near);
  const [message, setMessage] = useState("");
  const [searching, setSearching] = useState(false);

  async function search(event: FormEvent) {
    event.preventDefault();
    if (!query.trim() || searching) return;
    setSearching(true);
    setMessage("");
    try {
      const places = await searchPlaces(query.trim(), near);
      setFound(places);
      if (!places.length) setMessage("Nothing found. Try fewer words, or move the map to the spot.");
    } catch {
      setMessage(navigator.onLine ? "Search is not answering. Move the map to the spot instead." : "Search needs internet. You can add the pin later.");
    } finally {
      setSearching(false);
    }
  }

  return (
    <Modal
      title="Find it on the map"
      variant="sheet"
      closeOnBackdrop={false}
      onClose={onClose}
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Back</button><button type="button" className="btn btn-primary" disabled={!center} onClick={() => center && onChoose(center, picked)}>Use this spot</button></>}
    >
      <form className="places-add" onSubmit={(event) => void search(event)}>
        <label className="sr-only" htmlFor={`${id}-query`}>Search for a place</label>
        <input id={`${id}-query`} type="search" enterKeyHint="search" value={query} maxLength={200} placeholder="Name and city" onChange={(event) => setQuery(event.target.value)} />
        <button type="submit" className="btn btn-secondary" disabled={searching || !query.trim()}>{searching ? "Searching…" : "Search"}</button>
      </form>
      {message && <p className="quick-hint" role="status">{message}</p>}
      {found && found.length > 0 && (
        <ul className="found-places" aria-label="Places found">
          {found.map((place) => (
            <li key={`${place.lat},${place.lng}`}><button type="button" aria-pressed={picked === place} onClick={() => { setPicked(place); setCenter(place); setView({ lat: place.lat, lng: place.lng }); }}><strong>{place.title}</strong><small>{place.address}</small></button></li>
          ))}
        </ul>
      )}
      <DeferredMap pins={[]} start={view} onMove={setCenter} />
      <p className="quick-hint">Search and maps come from OpenStreetMap services, so what you search for is sent to them.</p>
    </Modal>
  );
}
