import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { offlineApp } from "./pwa/plugin.ts";

/** Later builds always have a higher number: the UTC time as YYYYMMDDHHMM. */
const build = Number(new Date().toISOString().replace(/\D/g, "").slice(0, 12));
const enabled = process.env.SPLITWISER_OFFLINE_APP !== "off";
const look = process.env.SPLITWISER_LOOK === "ledger" ? "ledger" : "postcard";

export default defineConfig({
  // Clerk's Vercel integration provides the conventional NEXT_PUBLIC_ key.
  // Keep VITE_ support for a local override without exposing server secrets.
  envPrefix: ["VITE_", "NEXT_PUBLIC_"],
  define: { __APP_BUILD__: build, __OFFLINE_APP__: enabled, __LOOK__: JSON.stringify(look) },
  plugins: [react(), offlineApp({ build, enabled, look })],
});
