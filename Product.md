# SteamApp

SteamApp helps people compare Steam market listings against saved criteria. A Product List groups products for a game. A preset describes which results matter. A check records what happened when the application applied those criteria.

## Manual Checks

Choose a game, mode and Product List. Load the products for an existing list or expand Batch above the results to work through numbered listings. Select products and open the selection, or choose an automated check. Use history to revisit a run and inspect individual failures.

## Pending products

| Action | Effect |
| --- | --- |
| Skip this run | Skip the remaining occurrences of this product in this list for the current run, including later queue blocks. |
| Exclude until restored | Save a personal preference for this product and list. Other lists and users keep their selections. |
| Restore for future runs | Remove the saved preference. A skip already recorded for the current run still applies. |
| Check once | Include explicitly selected excluded products for this check and keep the saved preference. |

A worker can already have started a product while the panel is open. Refresh the pending products if a skip conflicts with a claim. Progress includes skipped products. The results distinguish them from checks that contacted the market.

## Administration

Administrators can configure Automatic Queue blocks, review diagnostic details and see internal activity totals. Ordinary members receive a generic failure message. Usage measurement uses application records and daily counters. No Google traffic tracker or extra analytics cookie is required.

## Account

Profile provides account editing, a JSON download after recent sign-in, account deletion and a Feedback link for privacy requests. Review [Security.md](Security.md) for data handling and remaining privacy decisions.

## Local validation

Follow [UI Validation](AGENTS.md#ui-validation). The browser suite uses the development Angular client with isolated API responses. Verify real authentication and persistence separately against a development database.
