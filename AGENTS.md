# Karpool backend: rules for agents

API for a US carpooling app. The app is a separate repository at `../karpool`.

**Status: see the table in `docs/plan.md`. Start a phase only when the owner asks for it.**

## Read first

| File | Read it | Update it |
|---|---|---|
| `AGENTS.md` (this file) | Before any change | When a convention, command or folder changes |
| `docs/plan.md` | Before starting or finishing a phase | Status table at the end of each phase; a phase's text when its scope changes |
| `docs/decisions.md` | Before choosing between approaches, or when a phase names a question | As soon as the owner decides something |
| `docs/architecture.md` | Before adding a table, module, provider or job | In the same change, when the design changes |
| `docs/frontend-analysis.md` | Before touching an endpoint the app uses | When a gap or bug listed there is closed |
| `docs/accounts.md` | Before using an outside service | When a key is added or a price or limit changes |
| `docs/operations.md` (from Phase 10) | Before deploying or handling an incident | When a step changes |
| `../karpool/AGENTS.md` | Before changing the app | Follow that repository's rules |

`CLAUDE.md` only points here. Do not add rules to it.

## Working with the owner

- One phase at a time. Before it: list prerequisites and open questions, and wait if something essential is missing. After it: explain how to test, and wait for confirmation.
- Build only what the phase lists. Put other ideas in `docs/decisions.md`.
- Ask before adding a screen or changing how one looks.
- Commit, push, deploy or create paid resources only when asked.
- Report honestly: what was tested, what was not, and what failed.

## Product rules

- Riders pay drivers directly. **Karpool never charges, holds or pays out seat fares.** Ignore app text that says otherwise.
- Karpool charges only for Prime. Riders **and** drivers need access to post, request and accept. Check it with `prime.access()`, never by asking a payment provider. A refusal is 402. No free rides, trials or voucher codes for now.
- Pool types: `car` and `bike` (motorcycle). No taxi. A bike ride needs a verified work email for both people.
- A ride with a confirmed co-rider cannot be changed, only cancelled.
- One person cannot have two upcoming rides (offer or request) less than 30 minutes apart. Posting or moving a ride into that gap is 409. Cancelled rides do not count.
- A driver never gets a rider's start, end or route. Pickup and drop are worked out on `open_line`, never on the full line, or a driver's home leaks. A rider never gets the driver's exact start or end, even after acceptance.
- One request has two viewers. Test what **both** see (`docs/frontend-analysis.md`, section 5.1).
- Money is in whole US cents. Distances are in meters. Phone numbers are E.164. Times are UTC in ISO 8601.
- Commute times are local `HH:mm` with an IANA time zone. Never store them as UTC.
- Co-riders see a first name and last initial.
- Never show another user's birth date, work email or emergency contact. Show a plate or phone number only after a request is accepted, and the phone only if `show_phone` is on.
- Blocks work in both directions, everywhere. Never tell anyone they were blocked.
- Seats change only in the requests module, under a lock on both rides in id order (`FOR NO KEY UPDATE`, see `docs/decisions.md` A17).
- Every notification names only the reader's own ride and places.

## Stack

TypeScript (strict), Node.js 24, Express 5, zod 4, zod-to-openapi, Drizzle, PostgreSQL 18 with PostGIS, pg-boss, ws, pino, Vitest, Docker. Do not add a framework, ORM, queue or Redis without a decision in `docs/decisions.md`.

Check the installed version's documentation before using a library. Do not rely on memory.

## Folder structure

Created in Phase 0 and filled in phase by phase.

```
src/
  server.ts             starts HTTP, WebSocket and jobs
  worker.ts             jobs; can run alone
  app.ts                builds the Express app (no port, so tests can use it)
  config.ts             the only file that reads process.env
  db/                   client, schema, custom PostGIS types
  http/                 middleware, errors, OpenAPI registry
  providers/            one folder per outside service: interface, local version, real version
  modules/<name>/
    routes.ts           paths, validation, status codes
    schemas.ts          zod schemas for requests and responses
    service.ts          rules and transactions
    repository.ts       database queries
    jobs.ts             background jobs, if any
drizzle/                generated migrations
contract/               copy of the app's openapi.json (app-openapi.json)
docs/api/openapi.json   generated; do not edit
test/                   helpers and tests that cross modules
```

## Conventions

**Code**
- Routes call services, and services call repositories. A module uses another module's service, never its tables.
- Every request and response has a zod schema registered for OpenAPI. Never return a database row directly.
- Work out prices, seats, distances and permissions on the server. Never trust them from the app.
- Pass the clock and providers in, so tests can control them.
- Comments explain why, not what.

**Errors**
- Always `{ "status": number, "message": string }`. The app shows `message` to people, so write it in plain language with a next step.
- Use 404, not 403, for something that belongs to someone else.
- Use 401 only when the session is over, because the app signs out. A wrong code is 400.

**Database**
- Change the schema only with a new migration. Never edit one that has been applied.
- Migrations must work while the old version is still running: add first, remove later.
- Use a transaction whenever two writes must agree, and lock the row when seats change.
- PostGIS points are **longitude, then latitude**. The app sends `{ latitude, longitude }`. Convert in one place.

**Jobs.** Safe to run twice, and safe to retry.

**Security**
- Secrets live in `.env`, which git ignores. Never print, log, commit or ask for one in chat. Add new names to `.env.example` without values.
- Never log tokens, codes, phone numbers, emails, addresses or coordinates.
- Local stand-in providers must refuse to start in production.
- Use fictional people and 555-01xx numbers in seeds and tests.

## The app contract

- The contract starts from `../karpool/src/services/contract/schemas.ts` and `../karpool/docs/api/openapi.json`.
- When the code and the document differ, the app's code wins. Known gaps are in `docs/frontend-analysis.md`.
- Prefer adding fields to changing them. Older versions of the app stay on people's phones.
- For a contract change, update together: the server schema, the app's `schemas.ts`, its `scripts/export-api-contract.ts` and its mock server. Then run `npm run api:contract` in the app, and copy the result to `contract/`.
- The app must always run on the mock when `EXPO_PUBLIC_API_URL` is empty. With an address, it uses the server for everything, so parts not built yet answer with an empty list or 501.
- The mock plays one person. Do not copy its logic without checking `docs/frontend-analysis.md`, section 5.2.
- Port the rules in `../karpool/tests/booking.test.ts`.

## Tests

- Test real behaviour against PostgreSQL with PostGIS (a local Docker container, `npm run testdb:up`; a container in CI). Never point tests at development data. Replace only outside services.
- Every endpoint: success, invalid input, not signed in, and someone else's data.
- Seats, payments, codes and jobs: also repeated and simultaneous calls.
- A bug fix starts with a test that fails.

## Commands

`dev`, `build`, `start`, `lint`, `format`, `typecheck`, `test`, `db:generate`, `db:migrate`, `db:seed` (sample people too), `demo` (a sample co-rider), `job` (run one background job), `worker` (jobs alone), `prime:grant`, `openapi` and `contract:check` (see `README.md`).

Imports use the `.ts` extension. TypeScript stays on 6.0 until `typescript-eslint` supports 7.

## Before saying a task is done

1. Lint, typecheck and tests pass here, and in the app if it changed.
2. OpenAPI is regenerated.
3. The documents in the table above are up to date.
4. The owner has the steps to test it.
