import type { AppState, Group } from "./types";
import { today } from "./utils/dates";

const key = (accountId: string) => `fairshare:unfinished:${accountId}`;
const MAX_LINE = 300;

function readAll(accountId: string): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key(accountId)) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string, string> : {};
  } catch {
    return {};
  }
}

/** A line typed but not saved, one for each group. Kept on this phone only. */
export function unfinishedLine(accountId: string, groupId: string): string {
  const line = readAll(accountId)[groupId];
  return typeof line === "string" ? line.slice(0, MAX_LINE) : "";
}

export function keepUnfinishedLine(accountId: string, groupId: string, line: string) {
  try {
    const { [groupId]: _, ...rest } = readAll(accountId);
    const lines = line.trim() ? { ...rest, [groupId]: line.slice(0, MAX_LINE) } : rest;
    if (Object.keys(lines).length) localStorage.setItem(key(accountId), JSON.stringify(lines));
    else localStorage.removeItem(key(accountId));
  } catch {
    // Storage that is full or blocked only costs the reminder.
  }
}

export function forgetUnfinishedLines(accountId: string) {
  try {
    localStorage.removeItem(key(accountId));
  } catch {
    // Blocked storage has nothing to forget.
  }
}

/** Where a new cost most likely belongs: today's trip, else wherever this person last added one. */
export function likelyGroupId(state: AppState, personId: string): string {
  const open = state.groups.filter((group) => group.status !== "closed" && group.memberIds.includes(personId));
  const day = today();
  const now = open.filter((group) => group.startDate && group.endDate && group.startDate <= day && day <= group.endDate)
    .sort((a: Group, b: Group) => b.startDate!.localeCompare(a.startDate!))[0];
  if (now) return now.id;
  const last = state.expenses.filter((expense) => expense.createdBy === personId).sort((a, b) => b.createdAt - a.createdAt)[0];
  if (last) return open.some((group) => group.id === last.groupId) ? last.groupId! : "";
  return open.length === 1 ? open[0].id : "";
}
