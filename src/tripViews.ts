export type TripView = "trip" | "costs" | "balances" | "chat";

export const TRIP_VIEWS: Array<{ id: TripView; label: string }> = [
  { id: "trip", label: "Trip" },
  { id: "costs", label: "Costs" },
  { id: "balances", label: "Balances" },
  { id: "chat", label: "Chat" },
];

export function tripView(search: URLSearchParams): TripView {
  const view = search.get("view");
  return TRIP_VIEWS.find(({ id }) => id === view)?.id ?? "trip";
}

/** Kept in the query, so a refresh works without a new page address on the server. */
export function tripLink(groupId: string, view: TripView = "trip", open?: string): string {
  const query = new URLSearchParams();
  if (view !== "trip") query.set("view", view);
  if (open) query.set("open", open);
  return `/groups/${encodeURIComponent(groupId)}${query.size ? `?${query}` : ""}`;
}
