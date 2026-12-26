/** Which design this copy was built with. `SPLITWISER_LOOK=ledger` brings the old one back. */
export const POSTCARD = __LOOK__ === "postcard";

/** Marks the page before the first paint, so it never flashes in the other look. */
export function applyLook() {
  if (!POSTCARD) return;
  document.documentElement.dataset.look = "postcard";
  // Lets the poster and the tab bar reach the edges of a phone with a notch.
  document.querySelector('meta[name="viewport"]')?.setAttribute("content", "width=device-width, initial-scale=1.0, viewport-fit=cover");
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const bar = () => {
    // A trip page has its own colour there and puts this one back.
    if (!document.querySelector(".trip-page")) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", barColor());
  };
  bar();
  dark.addEventListener("change", bar);
}

/** The colour of the phone's status bar on pages without a poster. */
export const barColor = () => (matchMedia("(prefers-color-scheme: dark)").matches ? "#14131a" : "#ffffff");
