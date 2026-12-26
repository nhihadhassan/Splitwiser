import { tripIsOver } from "./recap";
import type { Group } from "./types";

export type TripView = "trip" | "places" | "costs" | "balances" | "chat" | "recap";

export const TRIP_VIEWS: Array<{ id: TripView; label: string }> = [
  { id: "trip", label: "Trip" },
  { id: "places", label: "Places" },
  { id: "costs", label: "Costs" },
  { id: "balances", label: "Balances" },
  { id: "chat", label: "Chat" },
  { id: "recap", label: "Recap" },
];

type Viewed = Pick<Group, "type" | "status" | "endDate">;

/** Only trips have places to stay and go, and only a finished one has a recap. */
export const viewsFor = (group: Viewed) => TRIP_VIEWS.filter(({ id }) => id === "places" ? group.type === "trip" : id !== "recap" || tripIsOver(group));

export function tripView(search: URLSearchParams, group: Viewed): TripView {
  const view = search.get("view");
  return viewsFor(group).find(({ id }) => id === view)?.id ?? "trip";
}

/** Kept in the query, so a refresh works without a new page address on the server. */
export function tripLink(groupId: string, view: TripView = "trip", open?: string): string {
  const query = new URLSearchParams();
  if (view !== "trip") query.set("view", view);
  if (open) query.set("open", open);
  return `/groups/${encodeURIComponent(groupId)}${query.size ? `?${query}` : ""}`;
}
