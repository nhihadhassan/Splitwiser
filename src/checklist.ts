import type { Group, TripItem } from "./types";
import { groupCurrency } from "./utils/currency";

type Task = Pick<TripItem, "title" | "url" | "notes">;

/** Official travel advice, for groups that keep their money in Canadian dollars. */
function travelAdvice(group: Group): string | undefined {
  if (groupCurrency(undefined, group) !== "CAD") return undefined;
  return /\b(?:brazil|brasil)\b/i.test(group.name) ? "https://travel.gc.ca/destinations/brazil" : "https://travel.gc.ca/travelling/advisories";
}

/** What nearly every trip needs. Each person ticks their own. */
export function usualTasks(group: Group): Task[] {
  return [
    { title: "Check when your passport expires" },
    { title: "Visa and entry rules", url: travelAdvice(group) },
    { title: "Travel insurance" },
    { title: "Tell your bank you're travelling" },
    { title: "Power adapter and charger" },
    { title: "Open FairShare once before you fly", notes: "Wait for “Synced”. After that it works without internet." },
  ];
}
