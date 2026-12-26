import type { AppState, Group } from "./types";
import { groupCurrency, normalizedCurrency } from "./utils/currency";
import { nightsBetween, today, tripDates } from "./utils/dates";
import { formatMoney } from "./utils/money";

export interface RecapCard {
  id: string;
  label: string;
  /** The one thing to read. */
  big: string;
  detail?: string;
  /** Only ever shown or shared when the person switches amounts on. */
  amount?: string;
}

export const tripIsOver = (group: Pick<Group, "type" | "status" | "endDate">, now = today()) =>
  group.type === "trip" && (group.status === "closed" || Boolean(group.endDate && group.endDate < now));

const count = (total: number, one: string, many = `${one}s`) => `${total} ${total === 1 ? one : many}`;

/** Reads the trip and changes nothing. A card with nothing to say is left out. */
export function recapCards(state: AppState, group: Group, you?: string): RecapCard[] {
  const costs = state.expenses.filter((item) => item.groupId === group.id);
  const items = (state.tripItems ?? []).filter((item) => item.groupId === group.id);
  if (costs.length === 0 && items.every((item) => item.kind === "task" || item.kind === "cash")) return [];
  const currency = groupCurrency(state.defaultCurrency, group);
  const name = (id?: string) => state.people.find((person) => person.id === id)?.name ?? "Someone";
  const cards: RecapCard[] = [];
  const add = (card: RecapCard | false | undefined | "") => { if (card) cards.push(card); };

  const nights = nightsBetween(group.startDate, group.endDate);
  add({
    id: "cover", label: "The recap", big: group.name,
    detail: [tripDates(group.startDate, group.endDate), nights ? count(nights, "night") : "", count(group.memberIds.length, "person", "people")].filter(Boolean).join(" · "),
    amount: costs.length ? `${formatMoney(costs.reduce((sum, cost) => sum + cost.amount, 0), currency)} together` : undefined,
  });

  const places = items.filter((item) => item.kind === "place");
  const visited = places.filter((item) => item.doneBy.length > 0);
  add(visited.length > 0 && { id: "visited", label: "You made it to", big: count(visited.length, "place"), detail: visited.slice(0, 4).map((item) => item.title).join(", ") + (visited.length > 4 ? ` and ${visited.length - 4} more` : "") });
  const loved = [...places].sort((a, b) => b.votes.length - a.votes.length || a.createdAt - b.createdAt)[0];
  add(loved?.votes.length > 1 && { id: "loved", label: "Most wanted", big: loved.title, detail: `${count(loved.votes.length, "vote")}${loved.doneBy.length ? ", and you went" : ". Next time"}` });

  const inOrder = [...costs].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
  const first = inOrder[0];
  const firstPayer = first && [...first.splits].filter((split) => split.paid > 0).sort((a, b) => b.paid - a.paid)[0];
  add(firstPayer && { id: "first", label: "First to reach for the card", big: name(firstPayer.personId), detail: first.description });

  const paidTimes = new Map<string, number>();
  costs.forEach((cost) => cost.splits.forEach((split) => { if (split.paid > 0) paidTimes.set(split.personId, (paidTimes.get(split.personId) ?? 0) + 1); }));
  const often = [...paidTimes].sort((a, b) => b[1] - a[1]);
  // A tie has no winner worth announcing.
  add(often.length > 1 && often[0][1] > often[1][1] && { id: "often", label: "Paid most often", big: name(often[0][0]), detail: count(often[0][1], "time") });

  const meals = costs.filter((cost) => cost.category === "food" || cost.category === "drinks").length;
  add(meals > 1 && { id: "meals", label: "Meals and drinks", big: String(meals), detail: "Shared around the same table" });

  const days = new Map<string, number>();
  costs.forEach((cost) => days.set(cost.date, (days.get(cost.date) ?? 0) + 1));
  const busiest = [...days].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  add(busiest && busiest[1] > 2 && { id: "busiest", label: "Busiest day", big: tripDates(busiest[0], busiest[0]).replace(/, \d{4}$/, ""), detail: `${busiest[1]} things paid for` });

  const smallest = [...costs].sort((a, b) => a.amount - b.amount)[0];
  add(costs.length > 2 && { id: "smallest", label: "Yes, you split this too", big: smallest.description, detail: "The smallest cost of all", amount: formatMoney(smallest.amount, normalizedCurrency(smallest.homeCurrency ?? currency)) });

  const yours = you ? costs.reduce((sum, cost) => sum + (cost.splits.find((split) => split.personId === you)?.owes ?? 0), 0) : 0;
  add(yours > 0 && { id: "yours", label: "Your part in it", big: count(costs.filter((cost) => cost.splits.some((split) => split.personId === you && split.owes > 0)).length, "cost"), detail: `Out of ${costs.length}`, amount: `${formatMoney(yours, currency)} was your share` });
  return cards;
}
