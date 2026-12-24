const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function today(): string {
  return calendarDate(new Date());
}

export function yesterday(): string {
  const date = new Date();
  // Noon, so a clock change cannot skip a day.
  date.setHours(12);
  date.setDate(date.getDate() - 1);
  return calendarDate(date);
}

function calendarDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function isValidCalendarDate(value: string): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function monthDay(date: string): { month: string; day: string } {
  if (!isValidCalendarDate(date)) return { month: "—", day: "" };
  const [, m, d] = date.split("-");
  return { month: MONTHS[Number(m) - 1] ?? "?", day: String(Number(d)) };
}

/** "Jan 15 to 18, 2027", or "Dec 30, 2026 to Jan 2, 2027" across a year. */
export function tripDates(start?: string, end?: string): string {
  const parts = (date: string) => ({ ...monthDay(date), year: date.slice(0, 4) });
  if (!start || !end) {
    const known = start ?? end;
    if (!known) return "";
    const { month, day, year } = parts(known);
    return `${start ? "From" : "Until"} ${month} ${day}, ${year}`;
  }
  const from = parts(start);
  const to = parts(end);
  if (start === end) return `${from.month} ${from.day}, ${from.year}`;
  if (from.year !== to.year) return `${from.month} ${from.day}, ${from.year} to ${to.month} ${to.day}, ${to.year}`;
  const last = from.month === to.month ? to.day : `${to.month} ${to.day}`;
  return `${from.month} ${from.day} to ${last}, ${to.year}`;
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

export function nightsBetween(start?: string, end?: string): number {
  return start && end && isValidCalendarDate(start) && isValidCalendarDate(end) ? Math.max(0, dayNumber(end) - dayNumber(start)) : 0;
}

/** "12 days to go", "Day 4 of 11"; empty once a trip is over or when it has no dates. */
export function tripMoment(start?: string, end?: string, now = today()): string {
  if (!start || !isValidCalendarDate(start)) return "";
  const left = dayNumber(start) - dayNumber(now);
  if (left > 1) return `${left} days to go`;
  if (left === 1) return "Tomorrow";
  if (!end || !isValidCalendarDate(end) || now > end) return left === 0 ? "Today" : "";
  const total = dayNumber(end) - dayNumber(start) + 1;
  return total === 1 ? "Today" : now === end ? "Last day" : `Day ${1 - left} of ${total}`;
}

export function monthLabel(date: string): string {
  if (!isValidCalendarDate(date)) return "Date unavailable";
  const [y, m] = date.split("-");
  const monthName = new Date(Number(y), Number(m) - 1, 1).toLocaleString("en-US", {
    month: "long",
  });
  return `${monthName} ${y}`;
}

export function dayLabel(date: string): string {
  if (!isValidCalendarDate(date)) return "Date unavailable";
  const [y, m, d] = date.split("-");
  const parsed = new Date(Number(y), Number(m) - 1, Number(d));
  return parsed.toLocaleString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

export function relativeTime(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30);
  return `${months} month${months === 1 ? "" : "s"} ago`;
}
