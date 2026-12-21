# Karpool backend

API for the Karpool carpooling app (iOS and Android, US first). The app lives in its own repository, `../karpool`.

**Status: Phase 0 (foundation) is built. No product features yet.**

## Set up

Needs Node 24 and a [Neon](https://neon.com) project (PostgreSQL 18, US region). Docker is not needed.

1. Install:

   ```bash
   npm install
   ```

2. Copy the settings file, then fill in the three database links:

   ```bash
   cp -n .env.example .env
   ```

   - `DATABASE_URL`: Neon's **Connect** window, pooled.
   - `DATABASE_DIRECT_URL`: the same window, **Connection pooling** off.
   - `TEST_DATABASE_URL`: the direct link with the database name changed to `karpool_test`. Create it once in Neon (**Databases → New database**). Tests wipe it.

3. Prepare the database and start:

   ```bash
   npm run db:migrate
   ```

   ```bash
   npm run dev
   ```

The server is on `http://localhost:4000`: `/health`, `/ready`, `/openapi.json` and, in development, `/docs`.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Starts the server and restarts it on changes |
| `npm test` | Runs the tests against `karpool_test` |
| `npm run lint`, `npm run typecheck` | Code checks |
| `npm run build`, `npm start` | Compiles to `dist/` and runs it |
| `npm run db:generate` | Writes a migration from `src/db/schema.ts` |
| `npm run db:migrate` | Applies migrations to the development database |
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
