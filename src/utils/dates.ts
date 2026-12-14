const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function today(): string {
  const date = new Date();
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
