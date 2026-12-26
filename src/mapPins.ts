import type { MapPin } from "./components/PlacesMap";
import type { AppState, TripItem } from "./types";

const placed = (item: TripItem) => item.lat != null && item.lng != null;

/** Everything in a trip that has a spot on the map. */
export const pinsFor = (items: TripItem[]): MapPin[] => items.filter((item) => placed(item) && item.kind !== "task").map((item) => ({
  id: item.id, title: item.title, stay: item.kind === "stay", category: item.kind === "stay" ? "lodging" : item.category ?? "other", lat: item.lat!, lng: item.lng!,
}));

/** One pin for each trip: where it stays, else its first place. */
export function tripPins(state: AppState): MapPin[] {
  return state.groups.filter((group) => group.type === "trip").flatMap((group) => {
    const items = (state.tripItems ?? []).filter((item) => item.groupId === group.id && placed(item));
    const spot = items.find((item) => item.kind === "stay") ?? items[0];
    return spot ? [{ id: group.id, title: group.name, category: "transport" as const, lat: spot.lat!, lng: spot.lng! }] : [];
  });
}

/** Room for the map beside the list. */
export const WIDE = "(min-width: 1360px)";
