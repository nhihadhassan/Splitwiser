import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usualTasks } from "./checklist";
import { AddExpenseModal } from "./components/AddExpenseModal";
import { PostcardNav } from "./components/PostcardShell";
import { currentStay } from "./components/StayCard";
import { PlacesView } from "./pages/PlacesView";
import { readFoundPlaces, searchPlaces } from "./placeSearch";
import { unfinishedLine, keepUnfinishedLine } from "./quickAdd";
import { seedState } from "./seed";
import { installBrowser } from "./testing/browser";
import type { AppState, TripItem } from "./types";

const store = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("./store", () => ({ useStore: () => store.current, uid: () => "new-1" }));
vi.mock("./appShell", () => ({ useAppShell: () => ({ opensOffline: false }) }));
vi.mock("@clerk/react", () => ({ useAuth: () => ({}), useClerk: () => ({}) }));

let state: AppState;
let browser: ReturnType<typeof installBrowser>;
const trip = () => state.groups.find((item) => item.id === "group-coast")!;
const item = (id: string, kind: TripItem["kind"], extra: Partial<TripItem> = {}): TripItem => ({ id, groupId: "group-coast", kind, title: id, votes: [], doneBy: [], createdBy: "me", createdAt: 1, ...extra });

beforeEach(() => {
  browser = installBrowser();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  state = seedState();
  store.current = {
    state, currentPersonId: "me", peopleById: new Map(state.people.map((person) => [person.id, person])),
    session: { accountId: "account-1", capabilities: { manageAllGroups: true } }, photos: { waiting: [], problems: {} }, dispatch: vi.fn(), getToken: null,
  };
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const html = () => renderToStaticMarkup(<MemoryRouter><PlacesView group={trip()} /></MemoryRouter>);
const words = (text: string) => text.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("the Places tab", () => {
  it("shows a stay with its nights, price and link", () => {
    state.tripItems = [item("Loft", "stay", { url: "https://www.airbnb.com/rooms/1", date: "2030-06-05", endDate: "2030-06-10", priceMinor: 450000, currency: "BRL", address: "Rua Teste 12" })];
    const page = html();
    expect(words(page)).toMatch(/Jun 5 to Jun 10 · 5 nights R\$4,500\.00 in total, about R\$300\.00 each a night/i);
    expect(page).toContain('href="https://www.airbnb.com/rooms/1" target="_blank" rel="noopener noreferrer"');
  });

  it("never turns an unsafe stored link into something to tap", () => {
    state.tripItems = [item("Loft", "stay", { url: "javascript:alert(1)" })];
    expect(html()).not.toContain("javascript:");
  });

  it("puts the most wanted places first and the visited ones apart", () => {
    state.tripItems = [item("Few", "place", { votes: ["me"] }), item("Many", "place", { votes: ["me", "person-sam"] }), item("Seen", "place", { doneBy: ["me"] })];
    const page = words(html());
    expect(page.indexOf("Many")).toBeLessThan(page.indexOf("Few"));
    expect(page.indexOf("Been there")).toBeLessThan(page.indexOf("Seen"));
  });

  it("keeps other groups' places out", () => {
    state.tripItems = [item("Secret cabin", "place", { groupId: "group-cabin" })];
    expect(html()).not.toContain("Secret cabin");
  });

  it("links the cost made from a stay, but only one in the same group", () => {
    state.tripItems = [item("Loft", "stay")];
    const cost = { ...state.expenses.find((expense) => expense.groupId === "group-coast")!, tripItemId: "Loft" };
    state.expenses = [{ ...cost, id: "elsewhere", groupId: "group-cabin" }];
    expect(words(html())).toContain("Split the cost");
    state.expenses = [cost];
    expect(words(html())).toContain("In costs:");
    expect(words(html())).not.toContain("Split the cost");
  });

  it("offers nothing that changes a closed trip, nor a vote to someone who is not going", () => {
    state.tripItems = [item("Loft", "stay"), item("Bar", "place"), item("Passport", "task")];
    trip().memberIds = trip().memberIds.filter((id) => id !== "me");
    expect(html()).toMatch(/class="place-vote"[^>]*disabled/);
    trip().status = "closed";
    const page = html();
    expect(page).not.toMatch(/Paste a link|Split the cost|Add something to do|>Edit</);
    expect(page).toMatch(/type="checkbox"[^>]*disabled/);
  });
});

describe("tonight's stay", () => {
  const stays = [item("second", "stay", { date: "2030-06-10", endDate: "2030-06-15" }), item("first", "stay", { date: "2030-06-05", endDate: "2030-06-10" })];
  it.each([
    ["2030-06-01", "first", "Where you're staying next"],
    ["2030-06-09", "first", "Tonight"],
    // The day you leave one place, you sleep in the next.
    ["2030-06-10", "second", "Tonight"],
  ])("on %s is %s", (day, title, label) => {
    expect(currentStay(stays, day)).toMatchObject({ stay: { title }, label });
  });
  it("is nothing once the last one ends", () => expect(currentStay(stays, "2030-06-15")).toBeNull());
});

it("shows Places in the phone tabs of trips only", () => {
  const tabs = (id: string) => words(renderToStaticMarkup(<MemoryRouter initialEntries={[`/groups/${id}`]}><PostcardNav openGroupId={id} unread={{}} onAdd={() => undefined} /></MemoryRouter>));
  expect(tabs("group-coast")).toMatch(/Trip Places .*Balances Chat/);
  expect(tabs("group-cabin")).toMatch(/Home Costs .*Balances Chat/);
});

it("links official travel advice only for Canadian-dollar groups", () => {
  const link = (extra: object) => usualTasks({ ...trip(), ...extra }).find((task) => task.url)?.url;
  expect(link({ name: "Brazil", homeCurrency: "CAD" })).toBe("https://travel.gc.ca/destinations/brazil");
  expect(link({ name: "Lisbon", homeCurrency: "CAD" })).toBe("https://travel.gc.ca/travelling/advisories");
  expect(link({ name: "Brazil", homeCurrency: "USD" })).toBeUndefined();
});

describe("searching for a place", () => {
  it("skips answers it cannot use", () => {
    const at = (coordinates: unknown, properties: object = { name: "Bar" }) => ({ geometry: { coordinates }, properties });
    expect(readFoundPlaces(null)).toEqual([]);
    expect(readFoundPlaces({ features: [null, {}, at(["1", 2]), at([1, 95]), at([1, 2], {})] })).toEqual([]);
    expect(readFoundPlaces({ features: [at([-43.2, -22.9], { name: "Bar", street: "Rua A", housenumber: "1", city: "Rio" })] })).toEqual([{ title: "Bar", address: "Rua A 1, Rio", lat: -22.9, lng: -43.2 }]);
  });

  it("sends the words and a rough area, and nothing about the person", async () => {
    const fetch = vi.fn(async (..._: [string, RequestInit]) => Response.json({ features: [] }));
    vi.stubGlobal("fetch", fetch);
    await searchPlaces("Bar", { lat: -22.98765, lng: -43.12345 });
    const [url, options] = fetch.mock.calls[0];
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ q: "Bar", limit: "6", lang: "en", lat: "-23.0", lon: "-43.1" });
    expect(options).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
  });
});

it("fills in a cost made from a stay, ties it to the stay, and leaves an unfinished line alone", async () => {
  const saveExpense = vi.fn(async (..._: unknown[]) => undefined);
  store.current = { ...store.current, saveExpense };
  keepUnfinishedLine("account-1", "group-coast", "Taxi 12");
  const root = createRoot(browser.root);
  const start = { tripItemId: "Loft", description: "Loft", category: "lodging" as const, amountMinor: 45000, currency: "CAD" };
  await act(async () => root.render(<MemoryRouter><AddExpenseModal onClose={() => undefined} groupId="group-coast" start={start} /></MemoryRouter>));
  await act(async () => browser.click("Save"));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  expect(saveExpense).toHaveBeenCalledOnce();
  expect(saveExpense.mock.calls[0][0]).toMatchObject({ expense: { description: "Loft", amount: 45000, category: "lodging", tripItemId: "Loft", groupId: "group-coast" } });
  expect(unfinishedLine("account-1", "group-coast")).toBe("Taxi 12");
  await act(async () => root.unmount());
});

it.each([["task", "Edit thing to do"], ["place", "Edit place"], ["stay", "Edit stay"]] as const)("edits a %s as what it is", async (kind, title) => {
  state.tripItems = [item("Thing", kind), item("Cash for everyone", "cash", { priceMinor: 50_000 })];
  vi.stubGlobal("location", { ...window.location, search: "?open=Thing" });
  const root = createRoot(browser.root);
  await act(async () => root.render(<MemoryRouter initialEntries={["/groups/group-coast?view=places&open=Thing"]}><PlacesView group={trip()} /></MemoryRouter>));
  expect(browser.text()).not.toContain("Cash for everyone");
  await act(async () => browser.click("Edit"));
  expect(browser.text()).toContain(title);
  await act(async () => root.unmount());
});
