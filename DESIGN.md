# FairShare design: Postcard

Each trip is a poster with its own colour and scenery. The app around it stays quiet so the money is easy to read.

All colours, type, corners and motion are settings at the top of `src/design/postcard.css`. Use the settings, not new values. Existing pages follow the same settings through the shared `--color-*` and `--button-*` names in `src/styles.css`.

## Colour

- Poster colours come from `src/design/scenes.ts`: yellow beach, coral mountains, lilac city, mint home. They stay the same in light and dark, so text on them is always near-black.
- The beach poster is ipê yellow, cobalt, white and a black-and-white promenade wave.
- Cobalt means "you can press this". Yellow, outside posters, is only for what a typed line was understood to mean and for being all square.
- Teal means you get money. Orange means you owe. Always say it in words too.
- Light and dark follow the phone. Text contrast is at least 4.5 to 1.

## Type

- Unbounded for titles and the one big number on a screen. Onest for everything else.
- Both are bundled with the app. Nothing is loaded from another site.
- Money uses equal-width figures. Text boxes are at least 16 px, or an iPhone zooms in.

## Layout

- Phones first: 320 to 430 px wide, main actions in the lower half, targets at least 44 px.
- Tabs: Trip, Places, add, Balances, Chat. Groups that are not trips have Home and Costs instead of Trip and Places. A trip's costs open from **All costs** on its first page. The tabs follow the open group. Everything else is behind the person's face, top right.
- Settling up: **Pay** opens a sheet with the amount, e-Transfer email and message to copy, and PayPal when the receiver added their PayPal.Me name. Opening or copying never records anything. A payment to someone with an account waits until they tap **I got it**. Balances count it straight away. The first time a phone sees a group go from owing to all square, it gets the confetti.
- Recap: once a trip is closed or its last day has passed, Recap takes the Chat tab and links to the chat. Cards are worked out from the trip, drawn as pictures on the phone and never uploaded. Amounts stay off until switched on.
- Hide amounts: the eye beside the person's face turns every shown amount into dots, on this phone, until it is tapped again. Screens where an amount is being typed or paid keep the real one. App lock, in the person's menu, asks the phone for a face, fingerprint or passcode on opening and after a minute away. It hides the app; it does not encrypt what is saved.
- Pick your items: when a scanned receipt has at least two lines, the person adding it can let everyone pick their own. Each cost keeps its lines and who had them; `src/picks.ts` works out every share from those, so nothing else may write the shares while there are picks. Splitting another way removes the picks.
- Read pictures with Google: offered only when the server has a key, off on every phone until its owner turns it on. Google only suggests; amounts come back as printed text and our own code turns them into cents and adds them up. Anything it cannot read, the phone reads itself.
- Offline map: “Save this map for offline” keeps the streets around a trip's pins, at most 900 pieces, in its own cache (`src/mapArea.ts`), together with the map's own code. The offline worker is unchanged. “Near me” reads the position on a tap, keeps it only while the page is open and never sends it. Signing out removes every saved map.
- Notifications: offered only when the server has its key pair, and off until a person turns them on for that phone. They never show an amount or what was written (`api/_lib/notices.ts`). They are sent after a save has been answered, so they cannot slow or fail one. While the app is open it also asks every 15 seconds whether anything changed, for five minutes after the last touch.
- Lost a phone: anyone can sign out their other phones, and the owner can sign a friend out everywhere. The saved ledger leaves the phone when it next reaches the internet with the app open.
- Wide screens: from 1360 px a trip's map stays beside its costs, with the trip list on the left. `N` adds a cost from any page that has the Add button.
- Globe: Trips and groups shows every trip with a pin on a globe, drawn by the same map library. It turns until touched, and not at all when the device asks for less motion.
- Posters: beach, peaks, snow, desert, old town, city and home, chosen from a group's icon or name (`src/design/scenes.ts`). Keep the top half clear for the name and dates.
- Couvert: a fixed amount for each person, added after the 10% serviço and never part of it. Shown only while the serviço is on.
- Cash pot: money one person took out for everyone, kept with the trip's places as kind `cash`. It never changes a balance. A cost marked “Cash pot” is paid by whoever holds the cash (`src/cashPot.ts`).
- Pays next: during a trip, the home page names whoever is furthest behind, without the amount.
- Official receipt: the square code on a Brazilian receipt is read on the phone. Only a real `.gov.br` receipt page is kept, and it opens only when tapped.
- Plan another trip: copies places and to-dos into a new group. Money, dates, stays, notes, votes and who went stay behind (`src/tripTemplate.ts`).
- Dialogs are sheets from the bottom on phones, and lift above the keyboard.
- Wide screens keep the side list and show the tabs under the poster.
- Tabs live in the address (`/groups/<id>?view=balances`), so a refresh and old links work.

## Motion

- Quick (160 ms): presses. Clear (340 ms): sheets, tabs, new rows. Loud (under 2 s): confetti when a group becomes all square.
- Animate only `transform`, `opacity` and `clip-path`.
- With reduced motion, things fade, the scenery holds still and there is no confetti.

## Going back

`SPLITWISER_LOOK=ledger npm run build` builds the earlier dark design with its old tabs and pages. Set the same variable in Vercel and release again to return to it. Nothing stored changes. The home-screen colours in `public/manifest.webmanifest` were `#191b1d`.

Reconciliation keeps its own stylesheet and takes only this look's colours, type and corners.
