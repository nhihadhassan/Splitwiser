import type { AppState, FinancialMutation, SocialItem } from "../../src/types.js";

/** Shown on locked phones, so it never says how much. */
export interface Notice {
  to: string[];
  title: string;
  body: string;
  /** A newer notice with the same tag takes the place of the older one. */
  tag: string;
  url: string;
}

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 59)}…` : text);
/** People type "Dinner 240", and the number must not reach a locked screen. */
const withoutAmounts = (text: string) => short(text.replace(/[\p{Sc}]?\s*\d[\d.,\s]*/gu, " ").replace(/\s+/g, " ").trim()) || "a cost";

export function noticeFor(state: AppState, mutation: FinancialMutation, actorPersonId: string): Notice | null {
  const name = short(state.people.find((person) => person.id === actorPersonId)?.name ?? "Someone");
  const make = (people: string[], groupId: string | null, body: string, view: string, tag: string): Notice | null => {
    const group = state.groups.find((item) => item.id === groupId);
    const to = [...new Set(people)].filter((id) => id !== actorPersonId && (!groupId || group?.memberIds.includes(id)));
    if (!to.length) return null;
    return {
      to,
      title: group ? short(group.name) : "FairShare",
      body,
      tag: `${tag}:${groupId ?? actorPersonId}`,
      url: group ? `/groups/${encodeURIComponent(group.id)}?view=${view}` : `/friends/${encodeURIComponent(actorPersonId)}`,
    };
  };
  switch (mutation.type) {
    case "addExpense": {
      const { expense } = mutation;
      return make(expense.splits.map((split) => split.personId), expense.groupId, `${name} added ${withoutAmounts(expense.description)}.${expense.picks ? " Pick what you had." : ""}`, "costs", "costs");
    }
    case "addSettlement": {
      const { fromId, toId, groupId } = mutation.settlement;
      return make([fromId, toId], groupId, actorPersonId === fromId ? `${name} says they paid you back.` : `${name} recorded a payment with you.`, "balances", "payments");
    }
    case "confirmSettlement": {
      const settlement = state.settlements.find((item) => item.id === mutation.settlementId);
      return settlement ? make([settlement.fromId], settlement.groupId, `${name} got your payment.`, "balances", "payments") : null;
    }
    default:
      return null;
  }
}

export function noticeForMessage(state: AppState, item: SocialItem): Notice | null {
  const group = state.groups.find((entry) => entry.id === item.groupId);
  const to = group?.memberIds.filter((id) => id !== item.authorPersonId) ?? [];
  if (!group || !to.length) return null;
  const name = short(state.people.find((person) => person.id === item.authorPersonId)?.name ?? "Someone");
  return { to, title: short(group.name), body: `${name} wrote ${item.scope === "expense" ? "about a cost" : "in the chat"}.`, tag: `chat:${group.id}`, url: `/groups/${encodeURIComponent(group.id)}?view=${item.scope === "expense" ? "costs" : "chat"}` };
}
