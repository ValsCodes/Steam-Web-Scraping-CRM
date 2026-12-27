# SteamApp security

## Development environment

The Angular client uses https://localhost:4300 and the API uses https://localhost:7443. The Windows startup script exports the trusted ASP.NET development certificate to a temporary directory for Angular and removes the files on normal shutdown. Keep private keys, local secrets and database connection details outside source control.

## Access and diagnostics

The API authenticates requests and checks ownership for private runs and product exclusions. Automatic Queue and usage statistics require administrator access. The server filters manual check diagnostics before returning results to members. Administrators can inspect detailed failures. Treat diagnostic records and server logs as restricted data.

Exclusions belong to one account, Product List and product. Run-specific decisions also identify the run and workflow. The worker claims a position before processing it. A saved override applies to explicitly selected products for that run.

## Personal information

Account details support authentication and profile management. Favorites, inventory, votes, presets, exclusions and run history support user-selected features. Feedback supports service requests. Market requests, linked sign-in and email delivery involve the configured providers.

Profile export requires authentication within five minutes and uses the signed-in account identifier. The JSON file contains personal information. Store it privately. Account deletion can leave historical records. Feedback provides a request channel for additional access, correction, erasure, restriction, portability and objection requests.

The operator still needs to document controller contact details, lawful bases, retention and deletion schedules, provider agreements and transfers, and procedures for verifying and responding to requests. Review retained history after deletion before making a compliance claim.

## Validation evidence

Playwright uses synthetic accounts and intercepts API calls. Keep real credentials out of screenshots, traces, console output and fixtures. Restrict access to local test artifacts. For an incident report, include the affected workflow, role, time and a sanitized error reference.
