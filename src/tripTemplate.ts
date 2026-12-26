import type { TripItem } from "./types";

/** Places and to-dos only: no costs, prices, stays, dates, votes, or who went. */
export function copiedItems(items: TripItem[], groupId: string, newId: () => string): TripItem[] {
  return items.filter((item) => item.kind === "place" || item.kind === "task").map(({ kind, title, url, category, address, lat, lng }) => ({
    id: newId(), groupId, kind, title, url, category, address, lat, lng, votes: [], doneBy: [], createdBy: "", createdAt: 0,
  }));
}

/** To paste into any chat. */
export function placesAsText(name: string, items: TripItem[]): string {
  const places = items.filter((item) => item.kind === "place");
  return [name, ...places.map((place) => `• ${[place.title, place.address].filter(Boolean).join(", ")}${place.url ? `\n  ${place.url}` : ""}`)].join("\n");
}
