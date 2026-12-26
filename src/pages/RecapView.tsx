import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { GroupModal } from "../components/GroupModal";
import { placesAsText } from "../tripTemplate";
import { SCENE_COLOR, sceneFor } from "../design/scenes";
import { recapCards, type RecapCard } from "../recap";
import { recapImage, shareImage } from "../recapImage";
import { useStore } from "../store";
import { tripLink } from "../tripViews";
import type { Group } from "../types";
import { tripDates } from "../utils/dates";

const COLORS = Object.values(SCENE_COLOR);

export function RecapView({ group }: { group: Group }) {
  const { state, currentPersonId, session } = useStore();
  const [amounts, setAmounts] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [again, setAgain] = useState(false);
  const [copied, setCopied] = useState(false);
  const saved = (state.tripItems ?? []).filter((item) => item.groupId === group.id && (item.kind === "place" || item.kind === "task"));
  const cards = useMemo(() => recapCards(state, group, currentPersonId), [currentPersonId, group, state]);
  const first = COLORS.indexOf(SCENE_COLOR[sceneFor(group)]);
  const color = (index: number) => COLORS[(first + index) % COLORS.length];

  async function share(card: RecapCard, index: number) {
    setBusy(card.id);
    setError("");
    try {
      await shareImage(await recapImage(card, color(index), [group.name, tripDates(group.startDate, group.endDate)].filter(Boolean).join(" · "), amounts));
    } catch {
      setError("This card could not be shared. A screenshot works too.");
    } finally {
      setBusy("");
    }
  }

  return (
    <>
      <h2 className="trip-title">Recap</h2>
      {cards.length === 0 ? <p>There is nothing to look back on yet. Costs and places make the recap.</p> : (
        <>
          <ul className="recap" tabIndex={0} aria-label="Recap cards">
            {cards.map((card, index) => (
              <li key={card.id} style={{ backgroundColor: color(index) }}>
                <h3><small>{card.label}</small> <span>{card.big}</span></h3>
                {card.detail && <p>{card.detail}</p>}
                {amounts && card.amount && <p>{card.amount}</p>}
                <button type="button" className="btn" disabled={busy !== ""} onClick={() => void share(card, index)}>{busy === card.id ? "Drawing…" : "Share"}<span className="sr-only"> {card.label}</span></button>
              </li>
            ))}
          </ul>
          {error && <p className="form-error" role="alert">{error}</p>}
          <label className="recap-amounts"><input type="checkbox" checked={amounts} onChange={(event) => setAmounts(event.target.checked)} /> <span>Show amounts, on shared cards too</span></label>
          <p className="quick-hint">Cards are drawn on your phone. Nothing is uploaded.</p>
        </>
      )}
      {saved.length > 0 && (
        <div className="recap-again">
          {session.capabilities.manageAllGroups && <button type="button" className="btn btn-primary" onClick={() => setAgain(true)}>Plan another trip from this one</button>}
          {saved.some((item) => item.kind === "place") && <button type="button" className="btn btn-secondary" onClick={() => void navigator.clipboard.writeText(placesAsText(group.name, saved)).then(() => setCopied(true), () => setError("The list could not be copied."))}>{copied ? "Copied" : "Copy the places for a friend"}</button>}
          <p className="quick-hint">Only places and to-dos. Never costs, dates, addresses of stays, or who went.</p>
        </div>
      )}
      {again && <GroupModal like={group} onClose={() => setAgain(false)} />}
      <Link className="btn btn-secondary recap-chat" to={tripLink(group.id, "chat")}>Open the chat</Link>
    </>
  );
}
