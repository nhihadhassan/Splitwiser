import { isValidCalendarDate } from "./dates.js";
import type { ExpenseCategory } from "../types.js";
import { isWebLink } from "./webLink.js";

/* Reads a pasted link, or a whole share message, on the phone. Nothing is
 * fetched: only what the address and the message already say is used. */

export interface SharedLink {
  kind: "stay" | "place";
  /** Cleaned of tracking. Absent when there was only text. */
  url?: string;
  title?: string;
  /** Only from a screenshot. */
  address?: string;
  category?: ExpenseCategory;
  lat?: number;
  lng?: number;
  date?: string;
  endDate?: string;
}

/** Host endings, checked on whole labels so "notairbnb.com" is not Airbnb. */
const isOn = (host: string, ...names: string[]) => names.some((name) => host === name || host.endsWith(`.${name}`));
/** Brands that use many country endings: airbnb.ca, airbnb.com.br, google.co.uk. */
const isBrand = (host: string, name: string) => new RegExp(`(?:^|\\.)${name}\\.[a-z]{2,3}(?:\\.[a-z]{2})?$`).test(host);

type Site = "airbnb" | "booking" | "vrbo" | "hotel" | "google-maps" | "apple-maps" | "tiktok" | "instagram" | "youtube";

const SITE_NAMES: Record<Site, string> = {
  airbnb: "Airbnb", booking: "Booking.com", vrbo: "Vrbo", hotel: "", "google-maps": "Google Maps", "apple-maps": "Apple Maps",
  tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube",
};

function siteOf(url: URL): Site | null {
  const host = url.hostname.toLowerCase();
  if (isBrand(host, "airbnb") || isOn(host, "abnb.me")) return "airbnb";
  if (isOn(host, "booking.com")) return "booking";
  if (isBrand(host, "vrbo")) return "vrbo";
  if (isBrand(host, "hotels") || isBrand(host, "expedia") || isOn(host, "hostelworld.com", "agoda.com")) return "hotel";
  if (isOn(host, "maps.app.goo.gl") || (host === "goo.gl" && url.pathname.startsWith("/maps"))) return "google-maps";
  if (isBrand(host, "google") && (host.startsWith("maps.") || url.pathname.startsWith("/maps"))) return "google-maps";
  if (isOn(host, "maps.apple.com", "maps.apple")) return "apple-maps";
  if (isOn(host, "tiktok.com")) return "tiktok";
  if (isOn(host, "instagram.com")) return "instagram";
  if (isOn(host, "youtube.com", "youtu.be")) return "youtube";
  return null;
}

/** "Airbnb", "TikTok", or the site's own address. */
export function linkSource(link: string): string {
  if (!isWebLink(link)) return "";
  const url = new URL(link);
  const site = siteOf(url);
  return (site && SITE_NAMES[site]) || url.hostname.replace(/^www\./, "");
}

/** All that these sites need in the address. Everything else after "?" is dropped. */
const KEEP: Partial<Record<Site, string[]>> = {
  airbnb: ["check_in", "check_out", "adults", "children", "infants", "pets"],
  booking: ["checkin", "checkout", "group_adults", "group_children", "no_rooms"],
  vrbo: ["arrival", "departure", "adults", "children"],
  tiktok: [],
  instagram: [],
  youtube: ["v", "t", "list"],
};
const TRACKING = /^(?:utm_.+|fbclid|gclid|gbraid|wbraid|msclkid|mc_[ce]id|igshid?|si|g_ep|g_st|entry|skid|ref|ref_src|share_id|_hs.+|yclid)$/i;

function clean(url: URL, site: Site | null): string {
  const keep = site && KEEP[site];
  for (const name of [...new Set(url.searchParams.keys())]) {
    if (keep ? !keep.includes(name) : TRACKING.test(name)) url.searchParams.delete(name);
  }
  url.hash = "";
  return url.toString();
}

const words = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 120);

function decoded(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return "";
  }
}

function position(lat: string | undefined, lng: string | undefined): Pick<SharedLink, "lat" | "lng"> {
  if (!lat || !lng) return {};
  const at = { lat: Number(lat), lng: Number(lng) };
  // 0, 0 is what maps use for "unknown".
  const valid = Math.abs(at.lat) <= 90 && Math.abs(at.lng) <= 180 && (at.lat !== 0 || at.lng !== 0);
  return valid ? { lat: Number(at.lat.toFixed(6)), lng: Number(at.lng.toFixed(6)) } : {};
}

const PAIR = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

function fromMaps(url: URL): Pick<SharedLink, "title" | "lat" | "lng"> {
  const query = url.searchParams;
  const asked = ["q", "query", "name", "address", "daddr", "destination"].map((name) => query.get(name)).find(Boolean) ?? "";
  // The pin itself, then a named position, and only then the middle of the screen.
  const pin = url.href.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  const point = [query.get("coordinate"), query.get("ll"), query.get("sll"), asked].map((value) => value?.match(PAIR)).find(Boolean);
  const middle = url.pathname.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  const at = pin ?? point ?? middle;
  const named = decoded(url.pathname.match(/\/maps\/(?:place|search)\/([^/@]+)/)?.[1] ?? "");
  const title = [named, asked].find((value) => value && !PAIR.test(value) && !/^\d+°/.test(value));
  return { ...position(at?.[1], at?.[2]), title: title && words(title.split(",")[0]) };
}

function staying(url: URL): Pick<SharedLink, "date" | "endDate"> {
  const query = url.searchParams;
  const first = (...names: string[]) => names.map((name) => query.get(name)).find((value) => value && isValidCalendarDate(value)) ?? undefined;
  const date = first("check_in", "checkin", "arrival", "chkin");
  const endDate = first("check_out", "checkout", "departure", "chkout");
  return date && endDate && endDate > date ? { date, endDate } : {};
}

/** The words people see around a link, without what the app that shared it adds. */
function messageTitle(text: string): string | undefined {
  const line = text.split("\n").map((part) => part.trim()).find((part) => /[\p{L}\p{N}]/u.test(part));
  if (!line) return undefined;
  const title = words(line
    // "Loft in Santa Teresa · ★4.9 · 1 bedroom"
    .split(/\s+[·•|]\s+/)[0]
    .replace(/^(?:check out|look at|veja|confira|olha)\s+(?:this|this place|esse|este|isso)?\s*(?:on|no|na|em)?\s*/i, "")
    .replace(/\s*(?:on|no) (?:airbnb|booking\.com|tiktok|instagram|google maps)\b.*$/i, "")
    .replace(/^["“'‘]+|["”'’:!\-–\s]+$/gu, ""));
  return /[\p{L}\p{N}]/u.test(title) ? title : undefined;
}

const LINK = /https?:\/\/[^\s<>"“”]+/i;
/** A link typed without https://, only for sites this app knows. */
const BARE = /(?:^|\s)((?:www\.|m\.|vm\.|vt\.|maps\.)?(?:airbnb|booking|vrbo|tiktok|instagram|google)\.[a-z.]{2,6}\/[^\s<>"“”]+)/i;

/** null when there is nothing in the text at all. */
export function readSharedLink(input: string): SharedLink | null {
  const text = input.trim().slice(0, 4_000);
  if (!text) return null;
  const found = text.match(LINK)?.[0] ?? text.match(BARE)?.[1];
  if (!found) return { kind: "place", title: words(text) };
  const trimmed = found.replace(/[.,;:!?)\]}'’]+$/, "");
  const address = /^https?:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const title = messageTitle(text.replace(found, " ").replace(/https?:\/\/\S+/gi, " "));
  if (!isWebLink(address)) return { kind: "place", title: title ?? words(text.replace(found, " ")) };

  const url = new URL(address);
  const site = siteOf(url);
  const stay = site === "airbnb" || site === "booking" || site === "vrbo" || site === "hotel";
  const maps = site === "google-maps" || site === "apple-maps" ? fromMaps(url) : {};
  const dates = stay ? staying(url) : {};
  const cleaned = clean(url, site);
  const read = {
    kind: stay ? "stay" as const : "place" as const,
    // Cleaning can only make an address longer by escaping it.
    url: isWebLink(cleaned) ? cleaned : undefined,
    ...maps, ...dates,
    title: maps.title ?? title,
  };
  return Object.fromEntries(Object.entries(read).filter(([, value]) => value !== undefined)) as unknown as SharedLink;
}

/** True when a typed cost is really a link someone pasted. */
export const hasLink = (text: string) => LINK.test(text);

/** Opens directions or the place itself in the phone's map app. */
export function mapLink({ title, address, lat, lng }: { title: string; address?: string; lat?: number; lng?: number }): string {
  const query = lat != null && lng != null ? `${lat},${lng}` : [title, address].filter(Boolean).join(", ");
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}
