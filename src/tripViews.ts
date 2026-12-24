import type { Group } from "./types";

export type TripView = "trip" | "places" | "costs" | "balances" | "chat";

export const TRIP_VIEWS: Array<{ id: TripView; label: string }> = [
  { id: "trip", label: "Trip" },
  { id: "places", label: "Places" },
  { id: "costs", label: "Costs" },
  { id: "balances", label: "Balances" },
  { id: "chat", label: "Chat" },
];

/** Only trips have places to stay and go. */
export const viewsFor = (group: Pick<Group, "type">) => TRIP_VIEWS.filter(({ id }) => id !== "places" || group.type === "trip");

export function tripView(search: URLSearchParams, group: Pick<Group, "type">): TripView {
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
