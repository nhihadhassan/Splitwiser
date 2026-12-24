/// <reference types="vite/client" />

/** When this copy of the app was built, as YYYYMMDDHHMM in UTC. */
declare const __APP_BUILD__: number;
/** False in a build made to turn offline opening off. */
declare const __OFFLINE_APP__: boolean;
/** "postcard", or "ledger" for a build that keeps the old design. */
declare const __LOOK__: "postcard" | "ledger";
