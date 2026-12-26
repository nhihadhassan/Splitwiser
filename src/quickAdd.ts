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

/** On sign-out. */
export function forgetUnfinishedLines(accountId: string) {
  try {
    localStorage.removeItem(key(accountId));
    localStorage.removeItem(lastGroupKey(accountId));
  } catch {
    // Blocked storage has nothing to forget.
  }
}

const openGroups = (state: AppState, personId: string) => state.groups.filter((group) => group.status !== "closed" && group.memberIds.includes(personId));

/** The trip happening today. */
function tripToday(groups: Group[]): Group | undefined {
  const day = today();
  return groups.filter((group) => group.startDate && group.endDate && group.startDate <= day && day <= group.endDate)
    .sort((a, b) => b.startDate!.localeCompare(a.startDate!))[0];
}

/** Where a new cost most likely belongs: today's trip, else wherever this person last added one. */
export function likelyGroupId(state: AppState, personId: string): string {
  const open = openGroups(state, personId);
  const now = tripToday(open);
  if (now) return now.id;
  const last = state.expenses.filter((expense) => expense.createdBy === personId).sort((a, b) => b.createdAt - a.createdAt)[0];
  if (last) return open.some((group) => group.id === last.groupId) ? last.groupId! : "";
  return open.length === 1 ? open[0].id : "";
}

const lastGroupKey = (accountId: string) => `fairshare:last-group:${accountId}`;

export function rememberGroup(accountId: string, groupId: string) {
  try {
    localStorage.setItem(lastGroupKey(accountId), groupId);
  } catch {
    // Blocked storage only means the app opens on another group.
  }
}

/** The group the app opens on: today's trip, the one last opened, the next trip, then the newest. */
export function homeGroup(state: AppState, personId: string, accountId: string, onlyTrips = false): Group | undefined {
  const open = openGroups(state, personId).filter((group) => !onlyTrips || group.type === "trip");
  let last: string | null = null;
  try {
    last = localStorage.getItem(lastGroupKey(accountId));
  } catch {
    // Fall through to the next guess.
  }
  const next = open.filter((group) => (group.startDate ?? "") > today()).sort((a, b) => a.startDate!.localeCompare(b.startDate!))[0];
  return tripToday(open) ?? open.find((group) => group.id === last) ?? next ?? [...open].sort((a, b) => b.createdAt - a.createdAt)[0];
}
