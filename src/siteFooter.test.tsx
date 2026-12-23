import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import App, { AuthenticatedProduct } from "./App";

vi.mock("@clerk/react", () => ({
  ClerkProvider: () => null,
  SignIn: () => null,
  UserButton: () => null,
  useAuth: () => ({ isLoaded: true, isSignedIn: false, userId: null }),
}));

vi.mock("./components/MovedNotice", () => ({ MovedNotice: () => null }));

const MAKER = '<a class="site-footer-maker" href="https://www.nhihadhassan.ca">Made by Nhihad Hassan, Toronto photographer</a>';
const signedOut = (path: string) => renderToStaticMarkup(
  <MemoryRouter initialEntries={[path]}><AuthenticatedProduct /></MemoryRouter>,
);

describe("the site footer", () => {
  it("lists the other projects on the sign-in screen", () => {
    const markup = signedOut("/");
    expect(markup).toContain(MAKER);
    expect(markup).toContain('<ul aria-labelledby="more-projects">');
    for (const site of ["reeltalk", "geomaster", "bhalo"]) {
      expect(markup).toContain(`href="https://${site}.nhihadhassan.ca"`);
    }
  });

  it("shows only the maker to invited people", () => {
    const markup = signedOut("/join");
    expect(markup).toContain(MAKER);
    expect(markup).not.toContain("More projects");
  });

  it("shows only the maker once signed in", () => {
    // Without an account service, development opens the signed-in screens.
    const markup = renderToStaticMarkup(<MemoryRouter><App /></MemoryRouter>);
    expect(markup).toContain(MAKER);
    expect(markup).not.toContain("More projects");
  });
});
