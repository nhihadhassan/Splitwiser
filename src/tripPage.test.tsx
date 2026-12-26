import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sceneFor } from "./design/scenes";
import { PostcardNav } from "./components/PostcardShell";
import { HomePage } from "./pages/HomePage";
import { TripPage } from "./pages/TripPage";
import { homeGroup, forgetUnfinishedLines, rememberGroup } from "./quickAdd";
import { seedState } from "./seed";
import { installBrowser } from "./testing/browser";
import { tripLink, tripView } from "./tripViews";
import type { AppState } from "./types";
import { today, tripMoment, yesterday } from "./utils/dates";

const store = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("./store", () => ({ useStore: () => store.current, uid: () => "new-1" }));
vi.mock("@clerk/react", () => ({ useAuth: () => ({}), useClerk: () => ({}) }));

let state: AppState;
const group = (id: string) => state.groups.find((item) => item.id === id)!;

beforeEach(() => {
  installBrowser();
  // The router's links warn about being drawn as text, which is all these tests need.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  state = seedState();
  store.current = {
    state, currentPersonId: "me", peopleById: new Map(state.people.map((person) => [person.id, person])),
    session: { accountId: "account-1", capabilities: { manageAllGroups: true } }, photos: { waiting: [], failed: [] }, dispatch: vi.fn(), getToken: null,
  };
});

const page = (path: string) => renderToStaticMarkup(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/groups/:groupId" element={<TripPage />} />
    </Routes>
  </MemoryRouter>,
);
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("the trip's moment", () => {
  it.each([
    ["2030-06-05", "2030-06-15", "2030-05-24", "12 days to go"],
    ["2030-06-05", "2030-06-15", "2030-06-04", "Tomorrow"],
    ["2030-06-05", "2030-06-15", "2030-06-05", "Day 1 of 11"],
    ["2030-06-05", "2030-06-15", "2030-06-08", "Day 4 of 11"],
    ["2030-06-05", "2030-06-15", "2030-06-15", "Last day"],
    ["2030-06-05", "2030-06-15", "2030-06-16", ""],
    ["2030-06-05", "2030-06-05", "2030-06-05", "Today"],
    ["2030-06-05", undefined, "2030-06-05", "Today"],
    ["2030-06-05", undefined, "2030-06-09", ""],
    [undefined, "2030-06-15", "2030-06-05", ""],
    ["soon", "2030-06-15", "2030-06-05", ""],
  ])("%s to %s on %s: %s", (start, end, now, expected) => {
    expect(tripMoment(start, end, now)).toBe(expected);
  });

  it("counts days across a clock change", () => {
    expect(tripMoment("2027-03-20", "2027-03-28", "2027-03-10")).toBe("10 days to go");
  });
});

describe("the group the app opens on", () => {
  const home = () => homeGroup(state, "me", "account-1")?.id;

  it("is today's trip, then the one last opened, then the next trip, then the newest", () => {
    Object.assign(group("group-coast"), { startDate: undefined, endDate: undefined });
    expect(home()).toBe("group-cabin");
    Object.assign(group("group-coast"), { startDate: "2999-03-02", endDate: "2999-03-09" });
    expect(home()).toBe("group-coast");
    rememberGroup("account-1", "group-cabin");
    expect(home()).toBe("group-cabin");
    Object.assign(group("group-coast"), { startDate: yesterday(), endDate: today() });
    expect(home()).toBe("group-coast");
  });

  it("never opens on a closed group or on one this person is not in", () => {
    rememberGroup("account-1", "group-city");
    expect(home()).not.toBe("group-city");
    state.groups = [group("group-city"), { ...group("group-cabin"), memberIds: ["person-sam"] }];
    expect(home()).toBeUndefined();
  });

  it("is forgotten at sign-out", () => {
    rememberGroup("account-1", "group-cabin");
    forgetUnfinishedLines("account-1");
    expect(localStorage.getItem("fairshare:last-group:account-1")).toBeNull();
  });
});

describe("posters", () => {
  it.each([
    ["Brazil", "trip", undefined, "beach"],
    ["São Paulo e Florianópolis", "trip", undefined, "beach"],
    ["Rios family", "home", undefined, "home"],
    ["Ski cabin", "trip", undefined, "snow"],
    ["Peru", "trip", undefined, "peaks"],
    ["Lisbon", "trip", undefined, "oldtown"],
    ["Sahara dunes", "trip", undefined, "desert"],
    ["Iceland in winter", "trip", undefined, "snow"],
    ["Somewhere", "trip", undefined, "city"],
    ["Flat", "home", undefined, "home"],
    ["Flat", "home", "palm", "beach"],
  ] as const)("%s, %s, %s: %s", (name, type, icon, scene) => {
    expect(sceneFor({ name, type, icon })).toBe(scene);
  });
});

describe("a trip page", () => {
  it("says what you are owed, in words, with the latest costs", () => {
    const text = words(page("/groups/group-coast"));
    expect(text).toContain("You are owed $390.91");
    expect(text).toContain("Group spent $985.50");
    expect(text).toContain("Your share $332.84");
    expect(text).toContain("Sam paid you");
    expect(text).toContain("You paid · split 3 ways");
  });

  it("lists who owes whom and how to pay it off", () => {
    const html = page("/groups/group-coast?view=balances");
    expect(words(html)).toContain("Jules pays you $243.33");
    expect(html).toContain('aria-label="Record payment from Jules to you"');
  });

  it("offers nothing that changes a closed trip", () => {
    for (const view of ["", "?view=costs", "?view=balances", "?view=chat"]) {
      const html = page(`/groups/group-city${view}`);
      expect(words(html)).toContain("This trip is closed");
      expect(html).not.toMatch(/Mark paid|Record another payment|Add a cost|Delete payment/);
    }
  });

  it("invites a first cost into an empty trip", () => {
    state.expenses = [];
    state.settlements = [];
    const text = words(page("/groups/group-coast"));
    expect(text).toContain("All square");
    expect(text).toContain("Add the first cost");
  });

  it("opens the tapped cost, and an unknown tab opens the trip", () => {
    const cost = state.expenses.find((item) => item.groupId === "group-coast")!;
    expect(page(tripLink("group-coast", "costs", cost.id))).toContain(`id="expense-detail-${cost.id}"`);
    expect(tripView(new URLSearchParams("view=nowhere"), { type: "trip" })).toBe("trip");
    expect(tripView(new URLSearchParams("view=places"), { type: "trip" })).toBe("places");
    // Only trips have places.
    expect(tripView(new URLSearchParams("view=places"), { type: "home" })).toBe("trip");
    expect(words(page("/groups/nope"))).toContain("could not be found");
  });

  it("hides trip settings from people who may not change them", () => {
    expect(words(page("/groups/group-coast"))).toContain("Trip settings");
    (store.current.session as { capabilities: object }).capabilities = {};
    expect(words(page("/groups/group-coast"))).not.toContain("Trip settings");
  });
});

describe("the tabs", () => {
  const tabs = (path: string, openGroupId?: string) => renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}><PostcardNav openGroupId={openGroupId} unread={{ "group-cabin": 3 }} onAdd={() => undefined} /></MemoryRouter>,
  );

  it("follow the open group and show its unread messages", () => {
    const html = tabs("/groups/group-cabin?view=balances", "group-cabin");
    expect(html).toMatch(/aria-current="page" href="\/groups\/group-cabin\?view=balances"/);
    expect(html.match(/aria-current/g)).toHaveLength(1);
    expect(words(html)).toContain("3 unread");
  });

  it("lead back to the start group from other pages, with none marked as open", () => {
    rememberGroup("account-1", "group-coast");
    expect(tabs("/activity")).toContain('href="/groups/group-coast?view=chat"');
    expect(tabs("/activity")).not.toContain("aria-current");
    expect(tabs("/groups/nope", "nope")).not.toContain("aria-current");
  });

  it("still lead somewhere before there is a group", () => {
    state.groups = [];
    expect(tabs("/")).toContain('href="/groups"');
    expect(words(page("/"))).toContain("Overview");
  });
});
