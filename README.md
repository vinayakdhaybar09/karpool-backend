# Karpool backend

API for the Karpool carpooling app (iOS and Android, US first). The app lives in its own repository, `../karpool`.

**Status: Phase 2 (profile, commute and work email) is built.** See the table in [docs/plan.md](docs/plan.md).

## Set up

Needs Node 24 and a [Neon](https://neon.com) project (PostgreSQL 18, US region). Docker is not needed.

1. Install:

   ```bash
   npm install
   ```

2. Copy the settings file, then fill in the database links and the secret:

   ```bash
   cp -n .env.example .env
   ```

   - `DATABASE_URL`: Neon's **Connect** window, pooled.
   - `DATABASE_DIRECT_URL`: the same window, **Connection pooling** off.
   - `TEST_DATABASE_URL`: the test database, which tests wipe. Fastest is the local one in Docker (see below): `postgres://karpool:karpool-local-test-only@127.0.0.1:5433/karpool_test`. Or use Neon: the direct link with the database name changed to `karpool_test`, created once in **Databases → New database**.
   - `JWT_SECRET`: a long random value of your own, from `openssl rand -base64 48`.

   **Local test database (optional, much faster).** Install Docker Desktop, then:

   ```bash
   npm run testdb:up
   ```

   The full test suite takes about 5 seconds against it, against more than 25 minutes on Neon. `npm run testdb:down` stops it and `npm run testdb:reset` deletes its data. Development still uses Neon.

3. Prepare the database and start:

   ```bash
   npm run db:migrate
   ```

   ```bash
   npm run dev
   ```

The server is on `http://localhost:4000`: `/health`, `/ready`, `/openapi.json` and, in development, `/docs`.

## Sign in from the app

No SMS or email is sent yet. Both codes appear in the server's terminal: `Sign-in code for the number ending 0123: ....` and `Email to an address at company.com | Your Karpool code | ....`

1. Find your Mac's address: `ipconfig getifaddr en0`.
2. In `../karpool/.env.local`, set `EXPO_PUBLIC_API_URL=http://<that address>:4000`.
3. Restart Expo with `npx expo start -c`. The phone and the Mac must be on the same Wi-Fi.

Leave `EXPO_PUBLIC_API_URL` empty to go back to the mock.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Starts the server and restarts it on changes |
| `npm test` | Runs the tests against `karpool_test` |
| `npm run lint`, `npm run typecheck` | Code checks |
| `npm run build`, `npm start` | Compiles to `dist/` and runs it |
| `npm run db:generate` | Writes a migration from `src/db/schema.ts` |
| `npm run db:migrate` | Applies migrations to the development database |
| `npm run demo -- <request, accept, decline, withdraw, cancel, status, leave-now, start, end, rate, history, write>` | Plays a sample co-rider against the running server, so one phone can test requests and ride day (not in production). Run `db:seed` first |
| `npm run job -- <post-commutes, close-rides, reminders, match-alerts, clean-up> [--at 2026-12-26T10:00:00Z]` | Runs one background job once, optionally as of another time (not in production) |
| `npm run worker` | Runs the background jobs alone. The server also runs them unless `JOBS_IN_SERVER=false` |
| `npm run db:seed` | Adds sample companies, and four sample people with rides tomorrow (not in production). Optional times: `-- 08:30 17:45` |
| `npm run prime:grant -- <phone> [plan]` | Gives Prime to an account: `prime-4` (default), `prime-12` or `prime-24` |
| `npm run openapi` | Rewrites `docs/api/openapi.json` |
| `npm run contract:check` | Lists app operations not built yet and fails on a shape mismatch |

While the server is not finished, app operations that return a list answer `[]`, and the others answer "This part is not built yet."

## Documents

| Document | What it is for |
|---|---|
| [AGENTS.md](AGENTS.md) | Rules, conventions and folder structure. Read before any change |
| [docs/plan.md](docs/plan.md) | The phases, with a prompt to start each one |
| [docs/frontend-analysis.md](docs/frontend-analysis.md) | What the app does today, and what the server must add or enforce |
| [docs/architecture.md](docs/architecture.md) | System design: data model, sign-in, matching, access, jobs, providers |
| [docs/decisions.md](docs/decisions.md) | Decisions made, and questions still open |
| [docs/accounts.md](docs/accounts.md) | Accounts and API keys to arrange, and when |
# karpool-backend
# karpool-backend
