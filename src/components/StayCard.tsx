import { useState } from "react";
import { Link } from "react-router-dom";
import { useStore } from "../store";
import { tripLink } from "../tripViews";
import type { Group, TripItem } from "../types";
import { monthDay, nightsBetween } from "../utils/dates";
import { formatMoney } from "../utils/money";
import { linkSource, mapLink } from "../utils/sharedLink";
import { isWebLink } from "../utils/webLink";

const short = (date: string) => Object.values(monthDay(date)).join(" ");

export function stayDates({ date, endDate }: Pick<TripItem, "date" | "endDate">): string {
  const nights = nightsBetween(date, endDate);
  if (date && nights) return `${short(date)} to ${short(endDate!)} · ${nights} ${nights === 1 ? "night" : "nights"}`;
  return date ? `From ${short(date)}` : endDate ? `Until ${short(endDate)}` : "";
}

/** Tonight's stay, else the next one, else one without dates. */
export function currentStay(items: TripItem[], day: string): { stay: TripItem; label: string } | null {
  const stays = items.filter((item) => item.kind === "stay").sort((a, b) => (a.date ?? "9").localeCompare(b.date ?? "9"));
  const tonight = stays.find((stay) => stay.date && stay.date <= day && (!stay.endDate || day < stay.endDate));
  if (tonight) return { stay: tonight, label: "Tonight" };
  const next = stays.find((stay) => stay.date && stay.date > day);
  if (next) return { stay: next, label: "Where you're staying next" };
  const undated = stays.find((stay) => !stay.date && !(stay.endDate && stay.endDate <= day));
  return undated ? { stay: undated, label: "Where you're staying" } : null;
}

export function OpenLink({ url, className = "btn btn-secondary" }: { url?: string; className?: string }) {
  // Checked again here: what is stored could come from anywhere.
  if (!url || !isWebLink(url)) return null;
  return <a className={className} href={url} target="_blank" rel="noopener noreferrer">Open in {linkSource(url)}</a>;
}

export function StayCard({ group, stay, readOnly, onEdit, onCost }: { group: Group; stay: TripItem; readOnly: boolean; onEdit: () => void; onCost: () => void }) {
  const { state } = useStore();
  const [copied, setCopied] = useState(false);
  const cost = state.expenses.find((expense) => expense.tripItemId === stay.id && expense.groupId === group.id);
  const nights = nightsBetween(stay.date, stay.endDate);
  const people = group.memberIds.length;
  const each = stay.priceMinor && nights ? Math.round(stay.priceMinor / nights / people) : 0;

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(stay.address!);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      // The address is on screen and can be selected by hand.
    }
  }

  return (
    <li className="stay-card">
      <svg className="stay-art" viewBox="0 0 390 96" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
        <circle cx="318" cy="38" r="22" fill="#ffc917" />
        <path d="M-10 96V62c60-22 110-20 170-8s150 10 240-14v56z" fill="#8fa0ff" />
        <path d="M52 96V52l44-32 44 32v44zM140 96V60h54v36z" fill="#1f3bff" />
        <path d="M84 96V72h24v24zM154 70h12v12h-12zM174 70h12v12h-12z" fill="#ffc917" />
        <path d="M-10 96v-8h410v8z" fill="#14131a" />
      </svg>
      <div className="stay-body">
        <h3>{stay.title}</h3>
        {(stay.date || stay.endDate) && <p className="stay-dates">{stayDates(stay)}</p>}
        {stay.priceMinor != null && (
          <p><strong>{formatMoney(stay.priceMinor, stay.currency)}</strong>{each > 0 && <> in total, about {formatMoney(each, stay.currency)} each a night</>}</p>
        )}
        {stay.address && (
          <p className="stay-address"><span>{stay.address}</span> <button type="button" className="link-button" onClick={() => void copyAddress()}>{copied ? "Copied" : "Copy"}</button></p>
        )}
        {stay.notes && <p className="stay-notes">{stay.notes}</p>}
        <div className="stay-actions">
          <OpenLink url={stay.url} />
          {(stay.address || stay.lat != null) && <a className="btn btn-secondary" href={mapLink(stay)} target="_blank" rel="noopener noreferrer">Directions</a>}
          {cost
            ? <Link className="btn btn-secondary" to={tripLink(group.id, "costs", cost.id)}>In costs: {formatMoney(cost.amount, cost.homeCurrency)}</Link>
            : !readOnly && <button type="button" className="btn btn-primary" onClick={onCost}>Split the cost</button>}
          {!readOnly && <button type="button" className="btn btn-secondary" onClick={onEdit}>Edit<span className="sr-only"> {stay.title}</span></button>}
        </div>
      </div>
    </li>
  );
}
