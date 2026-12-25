# Chrome Web Store materials

Open [the local gallery](preview.html) in a browser to compare the artwork and screenshots. This folder stays outside the extension build. The only artwork included in the extension is the [icon set](../public/icon/).

## Store listing

Use [listing.txt](listing.txt) for the English listing. The first line is the name, the second paragraph is the summary, and the rest is the detailed description. The name and summary match the manifest.

- Suggested category — **Tools**. The extension helps compare Steam Market offers.
- Suggested distribution — **Free**. Choose public or unlisted visibility when submitting.
- Store icon — [128 × 128 PNG](../public/icon/128.png). WXT also bundles the smaller icons.
- Small promotional tile — [440 × 280 PNG](small-440x280.png).
- Marquee promotional tile — [1400 × 560 PNG](marquee-1400x560.png).
- Editable originals — [SVG artwork](artwork/).

## Screenshots

Upload these 1280 × 800 PNGs in the suggested order below. Use the sentences as captions where supported. The screenshots show the built extension script and CSS running in Chrome against signed-out public Steam page captures. Offers, prices and availability change.

1. [Soda Popper](screenshots/05-professional-killstreak-soda-popper.png) — Compare two effects on the same weapon across multiple offers.
2. [Blutsauger Kit Fabricator](screenshots/02-specialized-killstreak-blutsauger-kit-fabricator.png) — Hover over a colored dot to identify the Sheen of the kit you’ll craft.
3. [Rocket Launcher](screenshots/01-professional-killstreak-rocket-launcher.png) — Read the Killstreaker name in grid view.
4. [Knife Kit](screenshots/04-specialized-killstreak-knife-kit.png) — Spot different Sheens on Specialized Kits.
5. [Knife Kit Fabricator](screenshots/03-professional-killstreak-knife-kit-fabricator.png) — See both output attributes on Professional Kit Fabricators.

## Privacy tab

### Single purpose

Identify and display Team Fortress 2 Killstreak Sheens and Professional Killstreaker effects on individual Steam inventory items and Community Market offers.

### Site access justification

The content script runs on steamcommunity.com Market home, search, active listings, TF2 item pages and profile inventory pages. It reads the item links, offer IDs and descriptions Steam loads for the visible items. It needs the main page context to match each image to Steam’s listing or inventory asset data. It adds badges and updates them when Steam replaces or reorders offers. No other websites or additional browser permissions are needed.

### Remote code

No. The extension packages all executable code, CSS and badge symbols locally. It reads Steam page data and does not download or execute remote code.

### Data handling

The extension reads website content, including the user’s visible TF2 inventory items and sell listings. It checks the current Market URL and uses pointer movement and scrolling to operate local tooltips. It does not record browsing history, transmit data, use analytics, or save user data persistently. It does not request passwords, cookies or authentication tokens.

Review the dashboard’s current disclosure definitions for website content, browsing activity and user interactions. Describe local processing even though the extension sends no data off the device. Only the publisher can certify the final declarations.

## Test instructions for reviewers

1. Set Steam item descriptions to English. Visit the [Professional Killstreak Rocket Launcher](https://steamcommunity.com/market/listings/440/Professional%20Killstreak%20Rocket%20Launcher) page in Chrome. Public offers can be inspected without signing in.
2. Scroll down to the individual sell offers. On a listing with both attributes, hover over the colored dot and the adjacent symbol. Compare both labels with Steam’s item details. Switch between grid and list views.
3. Visit the [Specialized Killstreak Blutsauger Kit Fabricator](https://steamcommunity.com/market/listings/440/Specialized%20Killstreak%20Blutsauger%20Kit%20Fabricator) page. Each verified recipe should show its output Sheen only.
4. Select Team Fortress 2 in a Steam profile inventory. Compare a badge with the selected item’s English description. Selecting the tile should still work.
5. If an item has no sellers, try another English Professional Killstreak item. Search cards that combine offers may have no badges. No purchase, trade or listing creation is required. The optional My Active Sell Listings view requires an existing Steam session and relevant sell listings.

## Before submitting

- Host [privacy.html](privacy.html) at a publicly accessible HTTPS URL. Confirm the page opens while signed out. Supply a monitored developer contact in your store profile.
- Confirm the publisher identity, support destination, distribution choices and rights to the screenshots. Keep the independent-project disclaimer in the listing.
- Verify that the production manifest and uploaded copy agree. Screenshots, promotional files, documentation and source SVGs stay outside the package.

See Google’s [listing guide](https://developer.chrome.com/docs/webstore/cws-dashboard-listing), [image requirements](https://developer.chrome.com/docs/webstore/images) and [user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq).
