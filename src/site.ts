export const OLD_SITE_URL = "https://splitwiser-xi.vercel.app";
export const NEW_SITE_URL = "https://fairshare.nhihadhassan.ca";
export const NEW_SITE_HOST = new URL(NEW_SITE_URL).host;

/**
 * The old address must keep opening the app rather than redirecting: changes
 * that never reached the server exist only in that address's browser storage.
 */
export const isOldAddress = () => window.location.origin === OLD_SITE_URL;
