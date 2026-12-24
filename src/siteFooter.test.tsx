import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import App, { AuthenticatedProduct } from "./App";

vi.mock("@clerk/react", () => ({
  ClerkProvider: () => null,
  SignIn: () => null,
  UserButton: () => null,
  useAuth: () => ({ isLoaded: true, isSignedIn: false, userId: null }),
  useClerk: () => ({ status: "ready" }),
}));

vi.mock("./components/MovedNotice", () => ({ MovedNotice: () => null }));

const MAKER = '<a class="site-footer-maker" href="https://www.nhihadhassan.ca">Made by Nhihad Hassan, Toronto photographer</a>';
const signedOut = (path: string) => renderToStaticMarkup(
  <MemoryRouter initialEntries={[path]}><AuthenticatedProduct /></MemoryRouter>,
);

describe("the site footer", () => {
  it.each([
    ["on the sign-in screen", () => signedOut("/")],
    ["to invited people", () => signedOut("/join")],
    // Without an account service, development opens the signed-in screens.
    ["once signed in", () => renderToStaticMarkup(<MemoryRouter><App /></MemoryRouter>)],
  ])("credits the maker and lists every project %s", (_, render) => {
    const markup = render();
    expect(markup).toContain(MAKER);
    expect(markup).toContain('<ul aria-labelledby="projects">');
    for (const site of ["reeltalk", "geomaster", "bhalo", "encore", "budgetbuddy"]) {
      expect(markup).toContain(`href="https://${site}.nhihadhassan.ca"`);
    }
    expect(markup).toContain('<span aria-current="true">FairShare, shared expenses</span>');
  });
});
