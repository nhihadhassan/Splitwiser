import { describe, expect, it } from "vitest";
import { tripDates } from "./dates";

describe("tripDates", () => {
  it.each([
    ["2027-01-15", "2027-01-18", "Jan 15 to 18, 2027"],
    ["2027-01-30", "2027-02-02", "Jan 30 to Feb 2, 2027"],
    ["2026-12-30", "2027-01-02", "Dec 30, 2026 to Jan 2, 2027"],
    ["2027-01-15", "2027-01-15", "Jan 15, 2027"],
    ["2027-01-15", undefined, "From Jan 15, 2027"],
    [undefined, "2027-01-18", "Until Jan 18, 2027"],
    [undefined, undefined, ""],
  ])("%s to %s", (start, end, expected) => {
    expect(tripDates(start, end)).toBe(expected);
  });
});
