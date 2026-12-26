import { describe, expect, it } from "vitest";
import { recapCards, tripIsOver } from "./recap";
import { seedState } from "./seed";
import { viewsFor } from "./tripViews";
import type { TripItem } from "./types";

const place = (id: string, votes: string[], doneBy: string[]): TripItem => ({ id, groupId: "group-coast", kind: "place", title: id, votes, doneBy, createdBy: "me", createdAt: 1 });
const state = seedState();
state.tripItems = [place("Lighthouse", ["me", "person-sam"], ["me"]), place("Cliffs", ["me"], [])];
const group = state.groups.find((item) => item.id === "group-coast")!;
const cards = recapCards(state, group, "me");
const card = (id: string) => cards.find((item) => item.id === id);

describe("recap", () => {
  it("tells the trip from its own costs and places", () => {
    expect(card("visited")).toMatchObject({ big: "1 place", detail: "Lighthouse" });
    expect(card("loved")).toMatchObject({ big: "Lighthouse", detail: "2 votes, and you went" });
    expect(card("first")?.detail).toBe("Harbour lodge");
    expect(card("smallest")?.big).toBe("Seaside market");
  });

  it("keeps money out of everything except the amount line", () => {
    for (const { label, big, detail } of cards) expect([label, big, detail].join(" ")).not.toMatch(/\$|\d[.,]\d\d/);
    expect(card("cover")?.amount).toContain((state.expenses.filter((cost) => cost.groupId === group.id).reduce((sum, cost) => sum + cost.amount, 0) / 100).toFixed(2));
  });

  it("only appears once a trip is over", () => {
    expect(tripIsOver({ type: "trip", endDate: "2030-06-15" }, "2030-06-15")).toBe(false);
    expect(tripIsOver({ type: "trip", endDate: "2030-06-15" }, "2030-06-16")).toBe(true);
    expect(tripIsOver({ type: "trip", status: "closed" }, "2030-06-16")).toBe(true);
    expect(tripIsOver({ type: "home", status: "closed" }, "2030-06-16")).toBe(false);
    expect(viewsFor({ type: "trip", endDate: "2999-01-01" }).map((view) => view.id)).not.toContain("recap");
  });

  it("has nothing to say about an empty trip", () => {
    expect(recapCards({ ...state, expenses: [], tripItems: [] }, group)).toEqual([]);
  });
});
