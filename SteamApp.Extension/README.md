# TF2 Killstreak Badges

Compare TF2 items in Steam inventories and on the Steam Community Market in Chrome. A colored dot shows the Sheen. A second symbol shows the Professional Killstreaker. Hover either for its full name. A blank image can also mean Steam did not supply verifiable data.

## Install locally

Use a current Node.js LTS and npm. From this directory run:

```sh
npm ci
npm run build
```

Open `chrome://extensions`, enable Developer mode, select **Load unpacked** and choose `.output/chrome-mv3` inside this directory. Open or reload a [TF2 listing](https://steamcommunity.com/market/listings/440/Professional%20Killstreak%20Rocket%20Launcher) with English item descriptions. After rebuilding, reload the extension and refresh the tab.

## Development

- `npm run dev` starts WXT development mode for Chrome.
- `npm test` runs Vitest with simulated DOM and listing fixtures.
- `npm run typecheck` prepares WXT types and checks strict TypeScript.
- `npm run build` emits the Chrome Manifest V3 package.

The extension is independent of SteamApp. It reads item details already present on the page, including your visible sell listings. It has no background service, credential access, persistent storage, analytics or additional network requests.

## How matching works

The content script runs in the page’s main world. The reader in `src/steam/listings.ts` checks the TF2 item link and Steam’s React data for that image. IDs stay strings to avoid rounding. Price, item name alone and card order never identify an offer.

- **Profile inventories** use the TF2 item description attached to each tile. The tile ID and click target must match the asset ID, app 440 and context 2. Select Team Fortress 2 on a profile inventory page to see the badges.
- **Item pages** require the listing ID to match the link’s single `detail` value, plus a valid asset ID, TF2 app IDs and matching market hash name.
- **My Active Sell Listings and Market home** can use the active sell row’s own listing ID and description. Buy orders are ignored. Recent sales need their own ID and descriptions.
- **Market search and home cards** often combine many offers and omit individual effects. The extension skips those results, even if an example description has a Sheen. A single result needs a verified listing ID and matching TF2 descriptions. Open the item page to compare individual offers.

These React fields and link formats are undocumented. A Steam update can leave images undecorated. Check the link, image selector and listing props together before adapting the reader. Never copy attributes from the page header. The observer reconciles changed offers and discards results for removed offers.

The parser in `src/tf2/attribute-parser.ts` accepts English attribute labels and the 14 specified names. Weapons and kits use individual lines. Fabricators use the parenthesized summary of the kit they produce. Unknown or conflicting values are suppressed independently. Team Shine uses both team colors. The renderer uses local symbols and plain text and lets clicks pass through.

## Manual checks

1. Compare two offers of the same item with different effects against Steam’s own item details. Verify the tooltips, list and grid views, price visibility and existing clicks without placing an order.
2. Repeat after sorting, filtering, loading more results and moving between items. Check for duplicate or stale icons. Confirm a Specialized kit has one dot and a Professional fabricator shows its output pair.
3. Check active sell listings on the account page and homepage, including two offers for the same weapon. Check that buy orders, grouped search cards, ordinary Killstreak items and non-TF2 listings remain undecorated. Test with other installed extensions where possible.
4. If Steam rate limits the page, wait for normal access. A fixture test cannot verify the current live interface.
