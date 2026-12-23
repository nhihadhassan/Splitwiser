import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { NotFoundPage } from "./pages/NotFoundPage";
import { ActivityPage } from "./pages/ActivityPage";
import { StoreProvider } from "./store";
import { legacyHashDestination, resolveRouteTitle } from "./routing";

describe("application routing", () => {
  it("recognizes clean routes and compatibility titles", () => {
    const context = { authState: "signed-in" as const };
    expect(resolveRouteTitle("/", context)).toBe("Overview · FairShare");
    expect(resolveRouteTitle("/groups", context)).toBe("Groups · FairShare");
    expect(resolveRouteTitle("/all", context)).toBe("Activity · FairShare");
    expect(resolveRouteTitle("/settlements", context)).toBe("Overview · FairShare");
  });

  it("uses authorized client-side names only when they are available", () => {
    const context = {
      authState: "signed-in" as const,
      groupNames: new Map([["group-safe", "Weekend trip"]]),
      friendNames: new Map([["friend-safe", "Taylor"]]),
    };
    expect(resolveRouteTitle("/groups/group-safe", context)).toBe("Weekend trip · FairShare");
    expect(resolveRouteTitle("/friends/friend-safe", context)).toBe("Taylor · FairShare");
    expect(resolveRouteTitle("/groups/missing", context)).toBe("Group · FairShare");
  });

  it("keeps authentication and error titles generic", () => {
    expect(resolveRouteTitle("/join", { authState: "signed-out" })).toBe("Invitation · FairShare");
    expect(resolveRouteTitle("/groups", { authState: "loading" })).toBe("Opening · FairShare");
    expect(resolveRouteTitle("/groups", { authState: "signed-out" })).toBe("Sign in · FairShare");
    expect(resolveRouteTitle("/not-a-route", { authState: "signed-in" })).toBe("Page not found · FairShare");
  });

  it("moves recognized legacy hashes to clean URLs once", () => {
    expect(legacyHashDestination("/", "", "#/groups/group-safe")).toBe("/groups/group-safe");
    expect(legacyHashDestination("/", "?from=bookmark", "#/activity?type=expense"))
      .toBe("/activity?type=expense&from=bookmark");
    expect(legacyHashDestination("/join", "?__clerk_ticket=safe-ticket", "#/verify"))
      .toBeNull();
    expect(legacyHashDestination("/", "", "#/unknown"))
      .toBeNull();
    expect(legacyHashDestination("/", "", "#clerk-db-jwt=fragment"))
      .toBeNull();
  });

  it("renders a semantic, privacy-safe 404 through MemoryRouter", () => {
    const markup = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/missing/private-looking-id"]}>
        <Routes><Route path="*" element={<NotFoundPage />} /></Routes>
      </MemoryRouter>,
    );
    expect(markup).toContain("This page could not be found");
    expect(markup).toContain("Back to Overview");
    expect(markup).not.toContain("private-looking-id");
  });

  it("preserves clean-route query strings, including invitation tickets", () => {
    function LocationProbe() {
      const location = useLocation();
      return <output>{`${location.pathname}${location.search}`}</output>;
    }
    const markup = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/join?__clerk_ticket=safe-ticket"]}>
        <LocationProbe />
      </MemoryRouter>,
    );
    expect(markup).toContain("/join?__clerk_ticket=safe-ticket");
  });

  it("uses the discussion filter on the first render and excludes ledger entries", () => {
    const markup = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/activity?type=social"]}>
        <StoreProvider accountId="local-owner" localOnly><ActivityPage /></StoreProvider>
      </MemoryRouter>,
    );
    expect(markup).toContain("No activity matches these filters.");
    expect(markup).not.toContain("Harbour lodge");
    expect(markup).not.toContain("$50.00");
  });
});
