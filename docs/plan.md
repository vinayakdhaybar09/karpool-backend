# Backend plan

**Status: Phase 9 done (tested by the owner on 2026-12-25).** Replanned on 2026-12-22 for the updated app (`frontend-gaps`, commit `042ea17`).

| # | Phase | Needs an account? | Status |
|---|---|---|---|
| 0 | [Foundation](#phase-0-foundation) | Yes: Neon (free) | Done |
| 1 | [Sign-in and sessions](#phase-1-sign-in-and-sessions) | No | Done |
| 2 | [Profile, commute and work email](#phase-2-profile-commute-and-work-email) | No | Done |
| 3 | [Places, routes, rides and access](#phase-3-places-routes-rides-and-access) | No (your existing OpenRouteService key is optional) | Done |
| 4 | [Matching and safety](#phase-4-matching-and-safety) | No | Done |
| 5 | [Requests, seats and notifications](#phase-5-requests-seats-and-notifications) | No | Done |
| 6 | [Ride day: start, end, ratings and daily rides](#phase-6-ride-day) | No | Done |
| 7 | [Chat](#phase-7-chat) | No | Done |
| 8 | [Buying Prime and referrals, with test payments](#phase-8-buying-prime-and-referrals) | No | Done |
| 9 | [Photos on local storage](#phase-9-photos-on-local-storage) | No | Done |
| 10 | [Cloud: Neon, Render, S3](#phase-10-cloud) (step 4, after testing) | Yes: free, except AWS (card) | Not started |
| 11 | [Stripe for Prime](#phase-11-stripe-for-prime) (step 1) | Yes: free in test mode | Built, waiting for the owner's test |
| 12 | [Real email (Resend)](#phase-12-real-email-resend-real-sms-twilio-is-phase-12b) (step 2) | Yes: Resend (free); a domain before launch | Built, waiting for the owner's test |
| 12b | [Real SMS (Twilio)](#phase-12b-real-sms-twilio) | Yes: Twilio, and a US phone to test | Not started |
| 13 | [Native build and push](#phase-13-native-build-and-push) | Yes: Expo, Firebase, Google Maps, paid Apple | Not started |
| 14 | [Launch readiness](#phase-14-launch-readiness) | Yes: the stores | Not started |

Phases 0 to 9 give a complete app on your own computer, with no account beyond GitHub. Phases 10 to 13 each replace local stand-ins with real services.

**Build order (owner decision, 2026-12-26).** Phase numbers stay, but the order changes. Hosting waits until the development that can be done on the owner's Mac is finished and tested, so the co-founder's keys arrive in the meantime.

| Step | What | Notes |
|---|---|---|
| 1 | Phase 11: Stripe for Prime | Test mode. Webhooks reach the Mac through the Stripe command-line tool, so Phase 10 is not needed |
| 2 | Phase 12: real email (Resend). SMS (Twilio) is Phase 12b, later | Email only for now; SMS codes stay in the server log |
| 3 | Testing and fixes | A full test pass of the app and server. **Sentry is added here** (moved from Phase 13) |
| 4 | Phase 10: hosting and S3 | Render, Neon, UptimeRobot, and S3 once the co-founder has set it up (see [s3-setup.md](s3-setup.md)). Photos on a hosted server are lost on restart until S3 exists |
| 5 | Phase 13: native build and push | Needs the hosted address from step 4 |
| 6 | Phase 14: launch readiness | |

Background: [what the app does](frontend-analysis.md), [design](architecture.md), [decisions and questions](decisions.md), [accounts](accounts.md).

## What changed from the first plan

- **Almost no app work.** The screens for requests, the ride page, ratings and deletion exist. Phases mostly connect them.
- **Access moves forward to Phase 3.** Posting, requesting and accepting now need Prime, so the server must answer "may this person?" before the first ride. Buying Prime stays in Phase 8. Until then a script grants it.
- **Phase 6 is larger.** It now has starting and ending a ride, and automatic rides for a week ahead.
- **Two parts are gone:** the Google Places phase and Google sign-in.
- **One switch.** The app goes to the server for everything or nothing (see below). The first plan had a list of finished endpoints inside the app.

## How each phase works

1. **Before:** the agent lists the prerequisites and open questions, and waits if something essential is missing.
2. **Build:** backend first, with tests. Then the listed app changes.
3. **Check:** the agent runs the automated checks and tells you what to try on your phone.
4. **Stop:** the next phase starts only after you confirm.

**Done, for every phase:** lint, typecheck and tests pass in both repositories; the app still works with no server set; `openapi.json` is regenerated in both; the status table above is updated. The phases below list only what is extra.

### Moving from the mock to the server

The app already chooses by one setting. With `EXPO_PUBLIC_API_URL` empty it uses the mock; with an address it uses the server for everything.

So the server answers for parts that are not built yet: **lists come back empty, and anything else says "This part is not built yet."** Each phase replaces some of these answers. `npm run contract:check` lists what is left.

| After phase | On the server, still missing |
|---|---|
| 1 | Onboarding cannot be finished |
| 2 | Rides cannot be posted |
| 3 | Home shows no matches |
| 4 | Request seat fails |
| 5 | Message fails; rides do not start or finish |
| 6 | Message fails |
| 7 | Prime cannot be bought in the app; use the script |

### Testing with one phone

The mock has a developer menu that plays the other person. The server gets the same as a script, `npm run demo`, which acts as a sample co-rider: send a request, accept, decline, cancel, start, end, write a message. It refuses to run in production.

### What would block an earlier phase, and the local replacement

| Blocked by | Phase | Local replacement |
|---|---|---|
| Twilio | 1 | The code is printed in the server log |
| Resend | 2 | The email is printed in the server log |
| OpenRouteService | 3 | Saved road lines for the sample trips, and a fixed place list |
| Buying Prime | 3 | `npm run prime:grant` |
| Push | 5 | The in-app notification list |
| Stripe | 8 | A test payment page on the server |
| S3 | 9 | Files on disk |

---

## Phase 0: Foundation

**Goal.** An empty but complete service: it starts, connects to PostgreSQL with PostGIS, reports its health, and has tests and CI.

**Prerequisites**
- A Neon project with PostgreSQL 18 in a US region. In `.env`: `DATABASE_URL` (the pooled link) and `DATABASE_DIRECT_URL` (the same link with connection pooling off).
- Tests use a second database, `karpool_test`, in the same project (`TEST_DATABASE_URL`). Phase 0 creates it. Docker is not needed on this Mac.
- An empty private GitHub repository, `karpool-backend`. Needed only for CI.
- Node 24. Already installed.

**Database.** PostGIS extension and the migration setup. No tables.

**Endpoints.** `GET /health` (process), `GET /ready` (database), `GET /openapi.json`, `GET /docs` (development only).

**App changes.** None.

**How to test**
1. `npm run db:migrate`, then `npm run dev`.
2. Open `http://localhost:4000/ready`.
3. `npm test`.

**Done when**
- A new clone starts with only the README commands.
- With a database address that does not answer, `/ready` fails and `/health` still passes.
- Unknown paths and errors return `{ status, message }`.
- CI passes on GitHub.

**Prompt**

```text
Start Phase 0 (Foundation) of the Karpool backend, in karpool-backend/.

Read AGENTS.md, docs/architecture.md, docs/decisions.md and Phase 0 in docs/plan.md first.
Check that Node is 24, that .env has DATABASE_URL and DATABASE_DIRECT_URL, and that the database is
PostgreSQL 18 with PostGIS available. If not, stop and tell me what is missing. Never print a link.
The database is on Neon; Docker is not installed on this Mac.

Build only:
- package.json, strict TypeScript, ESLint and Prettier matching ../karpool/.prettierrc, Vitest.
  Use the same TypeScript major version as the app unless all the tools support a newer one.
- A karpool_test database on the same Neon project, and TEST_DATABASE_URL in .env. Tests stop if it is
  missing or points at the development database. Add the names, without values, to .env.example.
- src/config.ts: environment variables validated with zod; the server stops with a clear message if one
  is missing or wrong.
- An Express 5 app made by a function (so tests need no port), and src/server.ts that starts it and shuts
  down cleanly.
- pino logging with a request id. Log the path without its query. Never log authorization headers, phone
  numbers, emails, codes or coordinates.
- helmet, a 1 MB JSON limit, and one error handler that returns { status, message }.
- Drizzle with a migration that enables PostGIS, and scripts db:generate and db:migrate.
- zod-to-openapi registration, GET /openapi.json, and docs/api/openapi.json written by npm run openapi.
- GET /health and GET /ready.
- Contract check: copy the app's docs/api/openapi.json to contract/app-openapi.json, and add
  npm run contract:check. It lists app operations the server does not have yet, and fails if one that exists
  has a different request or response shape.
- "Not built yet" answers, made from that contract file: operations that return a list answer [], all others
  answer 501 with "This part is not built yet." Refuse to start in production while any are left.
- A production Dockerfile, and a GitHub Actions workflow that runs lint, typecheck, tests (against a PostGIS service container, not
  Neon) and the build, and builds the image.

Do not add tables or features. Test health, readiness with the database down, unknown paths, bad JSON and
bad configuration. Update README.md with exact commands. Do not commit or push until I say so.
Finish by telling me how to test it, and wait for my confirmation.
```

---

## Phase 1: Sign-in and sessions

**Goal.** Real sign-in by phone code, sessions that refresh, sign-out, and the app's first connection to the server.

**Prerequisites**
- Phase 0.
- Your phone and Mac on the same Wi-Fi. No accounts: the code is printed in the server log.
- The app branch `frontend-gaps` merged into `main`, or your word to continue on it.

**Database.** `users`, `sessions`, `verification_codes`, `rate_limits`.

**Endpoints**

| Method and path | Notes |
|---|---|
| `GET /app/config` | Oldest supported app version, from a setting |
| `POST /auth/otp/send` | Limited per phone and per IP address |
| `POST /auth/otp/verify` | Creates the user if new. Adds `refreshToken` (K1). A wrong code is 400 |
| `POST /auth/refresh` | **New.** A new pair; reusing an old one ends the session |
| `POST /auth/sign-out` | The token stops working at once |
| `GET /users/me` | Basic version, so the app can start onboarding |

**App changes**
- `src/services/http/baseQuery.ts`: on a 401, refresh once and repeat the request. Sign out only if that fails.
- `src/services/storage/token.ts`: store both tokens.

**How to test**
1. Set `EXPO_PUBLIC_API_URL`, sign in on your phone with a US-format number and the code from the server log. The name step appears.
2. Enter a wrong code five times: it stops accepting attempts, and the app does not sign out.
3. Make access tokens last one minute in `.env`, wait, and use the app: still signed in.
4. Empty `EXPO_PUBLIC_API_URL`: everything works on the mock.

**Done when**
- An expired access token refreshes without the person noticing, even with several requests at once.
- A reused refresh token ends the session. A signed-out token fails at once.
- Tests show that the development code provider is refused in production.

**Prompt**

```text
Start Phase 1 (Sign-in and sessions) of the Karpool backend.

Read AGENTS.md, docs/architecture.md sections 2, 4 and 13, docs/frontend-analysis.md section 4, and Phase 1 in
docs/plan.md. In the app read src/features/auth, src/services/http, src/services/storage/token.ts and
src/features/app/UpdateGate.tsx. Check whether the app branch frontend-gaps is merged, and ask me if it is not.

Backend:
- Modules auth and users, with the four tables in the plan.
- SmsVerifier interface with a local version: random 4-digit code, stored hashed, 10 minutes, 5 attempts,
  printed in the log only in development. An optional DEV_OTP_CODE must be refused when NODE_ENV=production.
- JWT access tokens (15 minutes, changeable by a setting) and rotating refresh tokens (60 days, stored hashed).
  Reusing an old one ends the session, except the one just replaced, which works for 30 more seconds.
- requireAuth checks the token and that the session is still open. It refuses deleted users, and
  updates last_active_at at most once a minute.
- Wrong, expired or used-up codes are 400, never 401. The app signs out on 401.
- Record when the person accepted the terms, and which version, when they first sign in.
- Rate limits on sending and checking codes, per phone and per IP, kept in PostgreSQL.
- Tell me how to generate JWT_SECRET. Do not print a real one.
- The endpoints in the plan. Keep the field name "token", which the app reads.

App (../karpool), only what Phase 1 lists:
- Follow the app's AGENTS.md and read the Expo docs it points to.
- One shared refresh when several requests get a 401 together. Do not sign out when the server cannot be reached.
- Update src/services/contract/schemas.ts, scripts/export-api-contract.ts and the mock server together, then run
  npm run api:contract and npm test.

Test: wrong, expired and reused codes; attempt and send limits; refresh rotation and reuse; sign-out; a deleted
user; two refreshes at the same moment. Do not commit until I say so.
Finish with the steps to test on my phone, including how to find my Mac's address, and wait.
```

---

## Phase 2: Profile, commute and work email

**Goal.** The server owns everything in onboarding and the profile. A returning user on a new phone goes straight to Home.

**Prerequisites.** Phase 1. No accounts: email codes are printed in the server log.

**Database.** `profiles`, `vehicles`, `emergency_contacts`, `companies`, `company_domains`, `work_emails`, `commutes`. Sample companies.

**Endpoints**

| Method and path | Notes |
|---|---|
| `GET /users/me`, `PATCH /users/me` | Full profile. `commute` is missing until onboarding is finished |
| `PATCH /users/me/details` | Only the fields sent. Vehicles and emergency contact are included |
| `DELETE /users/me` | Removes personal data and ends sessions |
| `POST /commutes` | Includes seats, price and the two switches |
| `GET /companies` | |
| `POST /work-email/send-code`, `POST /work-email/verify` | Refuses personal email domains. The company comes from the domain |

**App changes**
- Read `GET /users/me` when the app opens, and use the reply of `PATCH /users/me` (K2, F4).

**How to test**
1. Finish onboarding as a driver, delete the app's data, sign in again: you land on Home with everything filled in.
2. Change your commute, then open the app on a second device: it shows the change.
3. Verify a work email with the code from the log. Try a Gmail address: refused. Change company: the tick goes away.
4. Delete the account, then sign in: a new user.

**Done when**
- All 8 profile steps survive a reinstall, except the photo (Phase 9).
- Tests show that birth date, emergency contact and work email never appear in another user's responses.

**Prompt**

```text
Start Phase 2 (Profile, commute and work email) of the Karpool backend.

Read AGENTS.md, docs/architecture.md sections 2, 3 and 12, docs/frontend-analysis.md sections 3 to 6, and Phase 2
in docs/plan.md. In the app read src/features/onboarding, src/features/profile, src/features/auth/useLoadAccount.ts
and src/features/rides/components/{CommuteTab,BikeEmailSheet}.tsx.

Backend:
- Modules users, companies and commutes, with the tables and endpoints in the plan.
- Take validation rules from the app's zod schemas. Also check that skills and interests are known values, the
  time zone is a real IANA zone, coordinates are in range, home and office are at least 200 m apart, and the person
  is 18 or older if a birth date is given.
- Details arrive one field at a time. Never clear a field that was not sent. null removes a vehicle or the contact.
- Accept inviteCode in PATCH /users/me and ignore it. Referrals come in Phase 8.
- Ignore photo addresses that start with file://. An empty photoUrl removes the photo.
- Mailer interface with a version that prints to the log. Reuse verification_codes for work email.
- Find the company from the email domain, and create it from the domain name when it is new. One work email belongs
  to one user. Changing to a different company removes the verification; sending the same one does not.
- Account deletion as in architecture.md section 12, as far as the tables exist. Free the phone number.

App (../karpool), only what Phase 2 lists, with as little change to screens as possible. A refresh must not
overwrite something the person is editing. Keep the mock working.

Test: partial updates, returning users, half-finished onboarding, domain matching, company changes, deletion, and
that private fields never reach other users. Do not commit until I say so. Finish with test steps and wait.
```

---

## Phase 3: Places, routes, rides and access

**Goal.** Post, edit, list and cancel real rides. The server decides who may. Map calls go through the server, and the map key leaves the app.

**Prerequisites.** Phase 2. Optional: `ORS_API_KEY`. You already have one in the app; make a second for the server. Without it, sample routes are used.

**Database.** `route_options`, `rides` with route lines and spatial indexes, `plans`, `entitlements`.

**Endpoints**

| Method and path | Notes |
|---|---|
| `GET /places/search`, `GET /places/recent`, `GET /places/saved` | Search gains `lat` and `lon`. Recent places come from your rides |
| `POST /places/reverse` | **New.** The address of a point on the map |
| `POST /routes` | **New.** Up to 3 routes, each with a `routeToken` |
| `GET /rides`, `POST /rides`, `PATCH /rides/{id}`, `DELETE /rides/{id}` | 402 without access. Adds `distanceM` |
| `GET /rides/{id}/affected` | Always 0 until Phase 5 (done: counts waiting and confirmed people) |
| `GET /subscriptions/me`, `GET /subscriptions/plans` | `access` and current plan; the three plans from the mock |

**App changes**
- `src/services/maps` calls the server when one is set. Remove `EXPO_PUBLIC_ORS_API_KEY`, then delete the old key, because it was readable inside the app (K3).
- Send `routeToken` when posting or editing; use `distanceM` for the price range (K4).
- Show the reason when a cancel is refused (F3).

**How to test**
1. Post a ride with no Prime: the app offers Prime. Run `npm run prime:grant`, and post again.
2. Post an offer with a via point, then edit its time, seats and price. The saved route stays.
3. Choose a point on the map and check its address.
4. Cancel a ride: it leaves the list.

**Done when**
- The server rejects a price above the limit, too many seats, a past time, an offer without a vehicle, and a bike ride without a verified work email.
- The app bundle contains no map key.
- Repeating the same route search makes one call to OpenRouteService.

**Prompt**

```text
Start Phase 3 (Places, routes, rides and access) of the Karpool backend.

Read AGENTS.md, docs/architecture.md sections 2, 3, 6, 7, 8 and 13, docs/frontend-analysis.md sections 4 to 7, and
Phase 3 in docs/plan.md. In the app read src/services/maps, src/services/mock/roads.ts, src/features/{places,routes,
rides}, src/features/payments and src/lib/{pricing,geo,time}.ts. Ask whether ORS_API_KEY is in .env. If it is not,
use the local providers.

Backend:
- RoutingProvider and PlacesProvider, each with a local version and an OpenRouteService version. The local routes
  reuse the app's saved road lines for the sample trips. Port the logic in the app's ors.ts, including the
  single-route fallback and the main-road name. Read the current OpenRouteService docs for the host and limits.
- Save road names along each route; Phase 4 uses them to name pickup points without extra calls.
- Cache identical requests. Turn provider errors into messages a person can act on.
- Modules places, rides and prime, with the tables and endpoints in the plan.
- Save two lines per ride: the full one, and open_line with both ends cut, as trimPath() does in the app.
- POST and PATCH /rides take a routeToken. Use the server's own line and distance, never the app's. PATCH without a
  token keeps the saved route when the trip is unchanged. Responses keep the contract's "route" field.
- Repeat the app's rules on the server: price range from pricing.ts, seat limits, the 15-minute grace period, 200 m
  between start and end, a vehicle of the right type for an offer, a verified work email for bikes. A seat request
  has 1 seat and no price.
- access(userId) as in architecture.md: Prime, however it was given, and nothing else. No trials, free rides or voucher codes.
  Refusals are 402.
- npm run prime:grant, which gives Prime to a phone number. It writes an entitlement with source "support".
- People can see and change only their own rides. Cancelling stores "cancelled"; it does not delete.
- The same ride posted twice within a minute returns the first one.

App (../karpool), only what Phase 3 lists. Keep route ids "0", "1", "2", because RouteMap.tsx does arithmetic on
them. The mock must still work with no key and no server. Update the contract and mock together. Remind me to delete
the old map key.

Test every rule, ownership, access with and without Prime and after it ends, the cache, provider failures, and that stored
geometry has longitude and latitude the right way round. Do not commit until I say so. Finish with test steps and
wait.
```

---

## Phase 4: Matching and safety

**Goal.** Home shows real people going your way. Profiles, blocking and reporting work.

**Prerequisites.** Phase 3.

**Database.** `blocks`, `reports`. Sample co-riders from a seed script that cannot run in production.

**Endpoints**

| Method and path | Notes |
|---|---|
| `GET /rides/{rideId}/matches` | `match.id` is the other person's ride |
| `GET /rides/{rideId}/matches/pools` | Counts for car and bike |
| `GET /people/{id}` | Person id |
| `GET /blocks`, `POST /blocks`, `DELETE /blocks/{id}` | Works in both directions |
| `POST /reports` | Stored. Handling them comes later |

**App changes.** None expected.

**How to test**
1. `npm run db:seed` adds four sample people with rides tomorrow (drivers at 08:00 and 17:30, riders five minutes later, along the sample home-to-office road). Post an offer or a seat request along the same road at about those times. Matches appear for both. `npm run db:seed -- 09:00 18:00` changes the two times.
2. Compare the pickup and drop points with the map.
3. Post the opposite direction: no matches.
4. Block someone: they disappear. Unblock them from Privacy and safety.

**Done when**
- Tests cover wrong direction, wrong time, too far, too few seats, your own ride and blocked people.
- A test tries to find a driver's home by posting seat requests around it, and never gets a point nearer than the open line's own ends. On a straight road that is 500 m; on a winding street it can be less in a straight line (decision A13).
- No response about a rider contains their start or end.
- With 10,000 sample rides, matching takes under 200 ms on your Mac and uses the spatial index.

**Prompt**

```text
Start Phase 4 (Matching and safety) of the Karpool backend.

Read AGENTS.md, docs/architecture.md section 5, docs/frontend-analysis.md section 5, and Phase 4 in docs/plan.md. In
the app read src/features/{matching,people,home}, tests/booking.test.ts, and privateView() and matchesFor() in
src/services/mock.

Backend:
- Module matching, which owns no tables, and module safety with blocks and reports.
- Matching in SQL with PostGIS, as in architecture.md. Put the distance and time limits in one file. Compute
  pickup, drop, alongM, times and distances in the query. Name stops from the saved road names.
- Work out pickup and drop on open_line only, before and after acceptance. Test that a driver's home cannot be found.
- Follow the table "What each person sees" exactly: a driver never gets a rider's start, end or line.
- distanceM is from the viewer's own start or end. pricePerSeat is the driver's price on both sides.
- Leave out rating below 3 ratings, and always leave out tier.
- People: first name and last initial only. Never phone, email, birth date or plate.
- Blocks apply in both directions, everywhere people appear. A blocked or deleted person's profile is 404, but a
  report about them still works.
- A seed script with fictional Bay Area people and 555-01xx numbers that refuses to run in production.

App: change nothing unless the contract check fails; tell me first.

Port the matching and privacy tests from the app's tests/booking.test.ts. Test every filter with small hand-made
routes, including a route that passes the same area twice. Show me the query plan and timing with 10,000 rides. Do
not commit until I say so. Finish with test steps and wait.
```

---

## Phase 5: Requests, seats and notifications

**Goal.** People ask, answer, and see who they are riding with. Both sides always agree on what happened.

**Prerequisites.** Phase 4.

**Database.** `ride_requests`, `notifications`.

**Endpoints**

| Method and path | Notes |
|---|---|
| `POST /ride-requests` | 402 without access |
| `GET /rides/{rideId}/requests` | Sent and received, from the viewer's side |
| `POST /ride-requests/{id}/accept`, `POST /ride-requests/{id}/decline`, `POST /ride-requests/{id}/withdraw` | |
| `POST /ride-requests/{id}/cancel` | Give up a seat, or remove a rider |
| `GET /rides/{rideId}/people` | Confirmed co-riders, with plate, and phone if shared |
| `GET /rides/{id}/affected` | Now counts real people |
| `GET /notifications`, `POST /notifications/read` | Adds kind `changed` (K5) |

**App changes**
- Add the kind `changed` with its icon.
- After acceptance, keep the driver's start and end rough for the rider. Pickup and drop stay exact (F6).

**What was built.** Everything above, plus: `npm run demo` (a sample co-rider for one-phone testing); blocking ends upcoming requests quietly (nobody is told it was a block); an account cannot be closed during a ride (409) and otherwise frees co-riders; a vehicle with a confirmed rider cannot be removed (S7); matching leaves out pairs with an open request (A15). The `changed` kind is in the app, its contract and its mock.

**How to test** (two devices, or one device and `npm run demo`)
1. The rider requests a seat. The driver accepts. Both see each other, and seats drop by one.
2. Two riders want the last seat: one gets it, and the other sees "Ride is full".
3. The driver cancels the ride: the rider is told, and their seat request is open again.
4. Check that the plate is hidden before accepting and shown after, and the phone only when sharing is on.
5. Change a ride with a waiting request: that person is told. With a confirmed rider: refused.

**Done when**
- A test with many simultaneous accepts never sells more seats than exist, and never gives a rider two drivers.
- No response to a rider contains the driver's exact start or end.
- For every way a request can end, a test checks what **both** people see.

**Prompt**

```text
Start Phase 5 (Requests, seats and notifications) of the Karpool backend.

Read AGENTS.md, docs/architecture.md sections 7, 8, 12 and 13, docs/frontend-analysis.md section 5, and Phase 5 in docs/plan.md. In the app read src/features/matching (above all requestStatus.ts), src/features/
rides/screens/RideScreen.tsx, src/features/notifications, tests/booking.test.ts, and the request handlers in
src/services/mock/server.ts. The mock plays one person; section 5 of the analysis lists what it leaves out.

Backend:
- Modules requests and notifications, with the tables and endpoints in the plan.
- One row per request, joining the offer and the seat request. One function turns it into what a given person sees,
  following the table in section 5.1 of the analysis.
- Accepting: one transaction that locks both rides in id order, checks everything in architecture.md section 8,
  changes both rides, saves the price, and closes requests that cannot happen now.
- Database rules for one open request per pair and one driver per seat request.
- Cancelling a seat or a ride, blocking, editing a ride with waiting requests, removing a vehicle and deleting an
  account all follow sections 5.2 of the analysis and 8 and 12 of the architecture. Each tells the other person.
  Never say that someone was blocked.
- A rider never gets the driver's exact start or end, also after acceptance. Check every response and notification.
- Plate, colour, model and phone only for accepted requests.
- One notify() function that stores the notification and calls PushSender, which only logs for now. rideId is always
  the reader's own ride, and so are the place names in the message.
- npm run demo: act as a sample co-rider (request, accept, decline, withdraw, cancel). Refused in production.

App (../karpool), only what Phase 5 lists. Update the contract and mock together.

Port the booking tests from the app. Test every state change from both sides, who may make it, simultaneous accepts,
two people accepting each other's ride at once, and repeated taps. Do not commit until I say so. Finish with test
steps and wait.
```

---

## Phase 6: Ride day

**Goal.** Drivers start and end rides, people rate each other, and daily rides post, remind and close by themselves.

**Prerequisites.** Phase 5.

**Database.** `ratings`, pg-boss tables (its own schema).

**Endpoints**

| Method and path | Notes |
|---|---|
| `POST /rides/{id}/start`, `POST /rides/{id}/end` | Driver only |
| `POST /ride-requests/{id}/rating` | 1 to 5 stars, or `null` for "We didn't ride" |
| `GET /users/me` | Adds your own rating, reviews and completed rides (K6) |

**App changes**
- Show your own rating in "How riders see you" (K6).
- Riders' daily rides: the mock posts them too, and the commute text and Prime button are the same for both roles (F1, F2).

**What was built.** Everything above, plus: `npm run job -- <name> [--at <time>]` runs one background job by hand, `npm run worker` runs the jobs alone, and `npm run demo` gains `leave-now`, `start`, `end`, `rate` and `history`. Jobs run inside the server by default (`JOBS_IN_SERVER=true`). The app shows your own rating, riders get daily rides in the mock, and the commute text and Prime button are the same for both roles. Decisions A23 to A28 are in `docs/decisions.md`.

**How to test**
1. Save a driver's commute: rides for the chosen days in the next 7 appear in My rides at once. Turn off the morning: those go away. Do the same as a rider: seat requests appear.
2. Cancel one daily ride, then run `npm run job -- post-commutes`: it does not come back.
3. Set a ride to leave now with `npm run demo`, then start and end it. The rider sees both, and both are asked to rate.
4. Leave a started ride alone and run the closing job with a later time: it is completed.

**Done when**
- Running any job twice changes nothing.
- Commute times are right in four US time zones and on both clock-change days.
- A failed map service never creates a ride with an invented line.
- Matches and profiles show real ratings, from the third one.

**Prompt**

```text
Start Phase 6 (Ride day) of the Karpool backend.

Read AGENTS.md, docs/architecture.md sections 8 and 9, docs/decisions.md (A7, A8, A9 and A12), docs/frontend-
analysis.md sections 5 and 6, and Phase 6 in docs/plan.md. In the app read src/features/rides/timing.ts, StartEndRide,
CommuteTab, CommuteSet, RateForm and PreviewTab, the commute, start, end and rating handlers in the mock server, and
the matching tests. Read the current pg-boss docs for the installed version.

Backend:
- Start and end as in architecture.md. They change the driver's ride and every confirmed rider's ride together, and
  notify. Keep the 30 minutes and 2 hours equal to the app's timing.ts.
- pg-boss started from src/worker.ts, able to run inside the server or alone.
- Jobs from architecture.md section 9: commute rides, closing rides, reminders, new matches, clean-up.
- Commute rides, for riders and drivers, follow section 9 exactly, including posting at once after the commute, role, vehicle, work email or
  Prime changes, and leaving edited, requested and cancelled rides alone. Use the commute's own time zone.
- npm run job -- <name> runs one job by hand. npm run demo gains: leave now, start, end and rate.
- Ratings: once per person per accepted request, within 7 days of the end. null counts as answered but not as a
  rating. Nobody can see who gave which rating. Use them in matches, people and GET /users/me.

App (../karpool), only what Phase 6 lists. Update the contract and mock together.

Test with a fixed clock: each job run twice, several time zones, both daylight-saving changes, ending by hand at the
same moment as the job, and retries after a failure. Do not commit until I say so. Finish with test steps and wait.
```

---

## Phase 7: Chat

**Goal.** Messages work, and arrive at once with no polling.

**Prerequisites.** Phase 5. No accounts.

**Database.** `conversations`, `conversation_members`, `messages`.

**Endpoints**

| Method and path | Notes |
|---|---|
| `GET /conversations`, `POST /conversations` | One chat per pair. `canSend` says whether you may write |
| `GET /conversations/{id}/messages`, `POST /conversations/{id}/messages` | Adds paging and `clientId` |
| `POST /conversations/{id}/read` | **New** |
| `WS /ws` | New messages, reads, notifications and ride changes |

**App changes** (K7)
- One WebSocket connection while signed in and in the foreground. It updates the RTK Query cache.
- With a server set, no more asking every 5 and 3 seconds. Refetch after reconnecting.
- Load older messages when scrolling up.

**What was built.** Everything above, plus: `npm run demo -- write [text]` (a sample person writes to you; it opens the chat first if needed). Events are `message.new`, `conversation.read`, `notification.new` and `ride.changed`; the last two carry no content, only "ask again". The app opens the socket when it is signed in and in front, reconnects with growing delays, and with a server set it no longer polls. Decisions A29 to A33 are in `docs/decisions.md`.

**How to test**
1. Send messages both ways: they arrive at once and the badge updates.
2. Turn Wi-Fi off and on: missed messages appear, and none are doubled.
3. Withdraw the request: the chat can be read but not written in.
4. Restart the server: the app reconnects.

**Done when**
- The app makes no repeated chat requests while idle.
- Tests show that only members can read a chat, and that signing out closes the socket.

**Prompt**

```text
Start Phase 7 (Chat) of the Karpool backend.

Read AGENTS.md, docs/architecture.md section 10, docs/frontend-analysis.md section 4, and Phase 7 in docs/plan.md. In
the app read src/features/chat, src/app/(tabs)/_layout.tsx, src/services/http and the chat handlers and tests of the
mock.

Work in two steps. First the REST endpoints, which the app already uses by asking again every few seconds; let me try
that. Then the WebSocket.

Backend:
- Module chat with the tables and endpoints in the plan. One conversation per pair of users, even if both start it
  at the same moment.
- Who may write follows architecture.md section 10. Work out canSend with the same function that guards sending.
- context is the reader's own ride, "Start → End", without a date.
- Messages: 1 to 1000 characters after trimming. A repeated clientId returns the first message.
- Reading messages also marks them read, as the contract says. Paging with "before" and "limit", in a stable order.
- ws on the same port at /ws. The access token is the first message, never in the URL. Close sockets that do not
  sign in within 5 seconds. Send pings, close dead sockets, limit message size and rate.
- Sending stays on REST. The socket only delivers events.
- Blocks stop both people from writing and hide the chat for the one who blocked.
- npm run demo gains: write a message.

App (../karpool), only what Phase 7 lists. Keep polling on the mock. Reconnect with increasing delays, and refresh
the access token when needed. Update the contract and mock together.

Test membership, every rule for writing, blocks, duplicates, paging, socket sign-in, expiry and reconnecting. Do not
commit until I say so. Finish with test steps and wait.
```

---

## Phase 8: Buying Prime and referrals

**Goal.** The full Prime flow, with pretend money: quote, checkout in the browser, history and referral rewards.

**Prerequisites.** Phase 6, because starting Prime posts daily rides. No accounts.

**Database.** `payments`, `referral_codes`, `referrals`, `referral_rewards`.

**Endpoints**

| Method and path | Notes |
|---|---|
| `POST /checkout/quote` | `tax` is `null`: added at checkout (K9) |
| `POST /subscriptions/checkout` | Returns a payment page on the server |
| `GET /checkout/done` | **New.** A web page that says to go back to the app |
| `GET /transactions` | **New** (K8) |
| `GET /referrals/me`, `POST /referrals/redeem` | |

**App changes**
- Show "Added at checkout" when there is no tax yet, and "before tax" beside the total (K9).
- Show real purchases and free weeks in Transactions (K8).

**What was built.** Everything above, plus: `Host`-based payment page addresses (the page opens on the same address the phone used for the API), `free-N` plans for referral rewards (not for sale), and a closed-checkout page for old links. The app's quote no longer has a mock tax rate, so the mock and the server both answer `tax: null`. Decisions A34 to A38 are in `docs/decisions.md`. No new npm package.

**How to test**
1. Buy Prime: the browser opens a test page. Press Pay and go back to the app: "You are on Prime", and a driver's daily rides appear.
2. Buy again: the end date moves later.
3. Press Decline: nothing is granted, and you can try again.
4. Sign up a second user with your code and buy Prime: you earn a free week.

**Done when**
- The same payment reported twice grants Prime once.
- Prime never starts because the app says so.
- No code outside the payments module mentions a payment provider.

**Prompt**

```text
Start Phase 8 (Buying Prime and referrals, with test payments) of the Karpool backend.

Read AGENTS.md, docs/architecture.md section 7, docs/frontend-analysis.md sections 4 and 5, and
Phase 8 in docs/plan.md. In the app read src/features/{payments,prime,invite}, NameScreen.tsx, TransactionsScreen.tsx and the
quote, checkout and referral parts of the mock.

Backend:
- Module payments (payments, PaymentProvider) and module referrals. Prime stays in the module from Phase 3.
- A test PaymentProvider that works like Stripe Checkout: it returns the address of a page on this server with Pay and
  Decline, and reports the result to the same code a real webhook will use. The address must open from a phone on my
  Wi-Fi. Refused in production.
- The server works out every amount, in whole cents. Never accept a price from the app.
- New time starts when the current time ends. Payment and entitlement are saved together. Starting a new checkout
  makes the person's earlier unpaid one unusable.
- When Prime starts, in any way, post the person's commute rides as in Phase 6.
- Referrals: a unique code per user, one referrer per user, no self-referral, counted on the friend's first purchase,
  each milestone rewarded once with the weeks in the mock. Redeeming the same code again answers valid: true.
  A code cannot be redeemed after a first purchase.
- Prime that came only from rewards must still fit the contract's subscription object.

App (../karpool), only what Phase 8 lists. Update the contract and mock together.

Test repeated and late payment reports, declines, extending, milestones and expiry with a fixed clock. Do not commit
until I say so. Finish with test steps and wait.
```

---

## Phase 9: Photos on local storage

**Goal.** Profile and vehicle photos that the right people can see.

**Prerequisites.** Phase 5, whose rules decide who sees vehicle photos. No accounts: files are kept on your Mac.

**Database.** `uploads`; photo keys on users and vehicles.

**Endpoints**

| Method and path | Notes |
|---|---|
| `POST /uploads` | Returns `uploadUrl` and `url`, as S3 will |
| `PUT /uploads/{key}` | **New.** Local only |
| `GET /photos/{name}` | **New.** A permanent address for a photo |
| Matches, chats, `GET /rides/{rideId}/people` | Add `photoUrl` (K10) |

**App changes**
- Show photos in match cards, match details, the ride page and chats; show the car photo to a confirmed rider (K10).
- Correct the word "bike" and its icon on the vehicle screens (F5).

**How to test**
1. Add a profile photo and look at it from the second device.
2. Add a car photo: a rider sees it only after acceptance.
3. Try a file that is too large or not an image: refused with a clear message.
4. Sign out and in again: the photos are still there.

**Done when**
- Location data inside photos is removed.
- Replacing a photo or deleting the account removes the old file.

**Prompt**

```text
Start Phase 9 (Photos on local storage) of the Karpool backend.

Read AGENTS.md, docs/architecture.md sections 2 and 11, docs/frontend-analysis.md sections 4 and 6, and Phase 9 in
docs/plan.md. In the app read src/features/uploads and src/ui/Avatar.tsx. This upload code has never run against a
real server, so test it on a phone early.

Backend:
- FileStore interface shaped like S3 presigned uploads, with a version that stores files in ./storage.
- Module uploads: JPEG, PNG and WebP up to 5 MB, as in the app. Check what the phone really sends on iPhone and
  Android, and refuse other types with a message that says what to do.
- POST /uploads returns uploadUrl and url. url is /photos/<random name> on this server and never expires, because the
  app stores it. It redirects to a short-lived file address.
- When a photo address is saved on a profile or vehicle, check that the file is the person's own, check its content,
  make it smaller and strip metadata, including location. Unused uploads are deleted after a day by a job.
- Vehicle photos go only to confirmed riders. Blocks hide photos.

App (../karpool), only what Phase 9 lists. Keep local photos working on the mock. Follow the Expo docs for the
installed SDK. Update the contract and mock together.

Test wrong types, large files, someone else's file, metadata removal and clean-up. Do not commit until I say so.
Finish with test steps and wait.
```

**What was built.** Everything above, plus: files are cleaned when they arrive (upright, 800 px for a profile photo and 1600 px for a car, plain JPEG, no metadata), `POST /uploads` takes an optional `kind`, the app sends the picture's bytes straight from the picker (reading the file back with `fetch` returned "File not found" on a phone), and a refused photo is logged with its size, type and first bytes only. One new package: `sharp`. Decisions A39 to A41 are in `docs/decisions.md`.

---

## Phase 10: Cloud

**Goal.** The server runs in the US on the internet, so phones work away from your Wi-Fi.

**Prerequisites.** Accounts: GitHub (repository pushed), **Neon** (PostgreSQL 18, US), **Render** (free plan, kept awake by UptimeRobot pinging `/health` every 5 minutes), **AWS** (S3 set up by the co-founder, see [s3-setup.md](s3-setup.md)). See [accounts.md](accounts.md). Until the MVP, free plans are used wherever possible; production-level plans (a separate Neon production project, paid Render) come at launch. **Sentry moved to Phase 13**, before real testing starts.

**Database.** The same migrations, on a Neon production database, separate from development and tests. No new tables.

**Endpoints.** None new.

**App changes.** Set `EXPO_PUBLIC_API_URL` to the hosted address. Local development stays possible.

**How to test**
1. Open `https://…/ready` on mobile data.
2. Run the sign-in, ride, photo and chat checks again against the hosted server.
3. Restore a Neon backup into a branch.

**Done when**
- A merge to `main` deploys after CI passes, with migrations run first.
- A failed deploy leaves the old version running.
- Neon compute use has been measured for a few days, and the plan chosen from that.

**Note.** Behind Render's proxy, Express must be told to trust it, or the per-address sign-in limits count everyone as one address. The code is printed only in development, so staging needs `DEV_OTP_CODE` until Phase 12.

**Note.** Until Phase 12 there is no real SMS, so the hosted server is a private test environment. The log-only providers are refused in production, so it runs as `staging`. There is no list of allowed phone numbers: the owner decided on 2026-12-25 that it is not needed for a development server with test data only. Do not share the address, and add a list before real people use it.

**Prompt**

```text
Start Phase 10 (Cloud) of the Karpool backend.

Read AGENTS.md, docs/architecture.md sections 1, 2, 9 and 11, docs/accounts.md, and Phase 10 in docs/plan.md. Read the
current Neon, Render and AWS S3 docs. List the accounts and environment variables you need and wait until I
confirm they are in .env or the Render dashboard. Never ask me to paste a secret in chat.

Build:
- Separate pooled and direct database addresses: pooled for the API, direct for migrations and pg-boss.
- The S3 FileStore with presigned uploads, a private bucket and the smallest possible permissions.
- render.yaml: US region, health check, migrations before release, clean shutdown for sockets and jobs.
- A "staging" environment where the log-only SMS and email and the test payment page work (no phone-number list; the owner decided it is not needed).
- A short docs/operations.md: deploy, roll back, read logs, restore a backup, replace a secret, change access rules.

Tell me exactly what to click in each dashboard. Do not create paid resources or deploy until I agree. Tell me the
expected monthly cost first. Finish with test steps and wait.
```

---

## Phase 11: Stripe for Prime

**Goal.** Real Prime purchases, with real sales tax, in test mode first.

**Prerequisites.** Phase 8. A **Stripe** account (test mode is free). The Stripe command-line tool on your Mac forwards webhooks to the local server, so Phase 10 is not needed (owner decision 2026-12-26: Phase 11 comes before hosting). The real webhook secret from a hosted address is created when Phase 10 is done.

**Database.** `payment_customers`, `webhook_events` (migration 0011).

**Endpoints**

| Method and path | Notes |
|---|---|
| `POST /subscriptions/checkout` | Now returns a Stripe Checkout page |
| `GET /checkout/done?session_id=…` | Asks Stripe, then shows the real result (and grants Prime if paid) |
| `POST /webhooks/stripe` | **New.** Signed messages from Stripe. Not in the app's contract |

**App changes.** None. The app already opens the address and waits.

**Decided while building (owner, 2026-12-26).** No Stripe command-line tool and no `stripe` package: the provider calls Stripe's web API directly, the return page confirms payments, and the webhook is tested with signed fake messages (A42 to A46). A real Stripe-to-server webhook is tested in Phase 10.

**How to test**
1. Set `PAYMENT_PROVIDER=stripe` in `.env` and restart the backend.
2. Pay with Stripe's test cards: `4242 4242 4242 4242` (success), `4000 0000 0000 9995` (declined), `4000 0025 0000 3155` (extra bank check). Any future date, any 3 digits, any ZIP.
3. Close the browser halfway: no Prime, and you can try again.
4. With tax on (`STRIPE_TAX=true`, after the dashboard address is saved): a California address adds tax, an Oregon address does not.

**Done when**
- The same webhook sent twice, or out of order, grants Prime once (tests pass).
- The return page grants Prime without a webhook.
- Tax differs between a state that taxes the plan and one that does not.

**Prompt**

```text
Start Phase 11 (Stripe for Prime) of the Karpool backend.

Read AGENTS.md, docs/architecture.md section 7, docs/decisions.md Q7, and Phase 11 in docs/plan.md. Check
Apple's guidelines 3.1.1(a) and 3.1.3, Google Play's payments policy and the Epic v. Apple case again today, tell me
what changed since the notes in decisions.md, and get my go-ahead before any code.

Then read the current Stripe docs for Checkout with one-time payments, Stripe Tax and webhooks. Use test keys only.
Refuse a live key unless NODE_ENV=production.

Build:
- A Stripe PaymentProvider behind the existing interface. Nothing outside the payments module may change.
- One-time payments. Checkout collects the billing address, and Stripe Tax adds the tax. The return addresses are the
  /checkout/done page.
- A webhook that checks the signature on the raw body, stores each event id, answers quickly and does the work in
  a job. Only the webhook grants Prime. Handle payments that are confirmed later.
- Save the tax and total that Stripe charged, and show them in GET /transactions.
- Tell me which tax code you chose, and ask me to confirm it with an accountant.
- Refunds are planned for later. Do not build them; only log refund and dispute events.

App: change nothing unless testing shows a problem; tell me first. Do not commit until I say so. Finish with test
steps, including how to run the Stripe command-line tool, and wait.
```

---

## Phase 12: Real email (Resend). Real SMS (Twilio) is Phase 12b

**Goal.** The work-email code reaches a real inbox. (Owner decision 2026-12-26: Twilio waits, see Phase 12b.)

**Prerequisites.** **Resend** with a sending key. A **domain** verified in Resend is needed before anyone but the owner can receive email. Until then `EMAIL_FROM=Karpool <onboarding@resend.dev>`, which delivers only to the address the Resend account was made with.

**Database.** None.

**Endpoints.** None new.

**App changes.** None. Only the work-email code is emailed.

**Built.** A Resend mailer through its web API (no package): 10-second timeout, up to two retries on network errors, 429 and 5xx, one idempotency key per email. A guard in front of it: `MAIL_DAILY_CAP` (default 90) and `MAIL_PAUSED`. A failure is a 502 with a plain message. `MAIL_PROVIDER=local` (the default) still needs no account. See A47 to A50.

**How to test**
1. Set `MAIL_PROVIDER=resend` (with `RESEND_API_KEY` and `EMAIL_FROM`) in `.env`, restart the backend.
2. In the app, verify a work email using the address your Resend account was made with. The email arrives, not in spam, and the code works.
3. Ask for codes repeatedly: the limit stops you.
4. Set `MAIL_PAUSED=true`, restart: no email, and the app shows a plain message.
5. Set `MAIL_PROVIDER=local`, restart: back to codes in the log.

**Done when**
- Local development still needs no account.
- A flood of requests cannot send more than the daily cap.

## Phase 12b: Real SMS (Twilio)

**Goal.** Sign-in codes reach real phones. Not started: waits for a Twilio account and a US phone for testing.

**Prerequisites.** A **Twilio** account with a Verify service set to 4 digits. A trial account texts only numbers you have verified.

**Build.** A Twilio Verify version of `SmsVerifier` (Twilio keeps the code, so `verification_codes` is used only for email); map its errors to our messages and keep our limits in front of it; a daily cap on SMS and a kill switch; US numbers only; tell the owner which Twilio settings to change for fraud protection and US-only sending. Emergency texts are sent by the person's own phone, so none are built.

**Done when.** Daily limits and Twilio's fraud protection are on, so fake sign-ups cannot run up a bill.

## Phase 13: Native build and push

**Goal.** Karpool as its own app rather than inside Expo Go, with push notifications.

**Prerequisites.** **Expo**, **Firebase** (free), a **Google Maps key** for the Android map and, for iPhone, the paid **Apple Developer Program**. Android can be done first, without Apple.

**Why so late.** On Android, push does not work in Expo Go since SDK 53 and needs a development build. iPhone push needs a paid Apple account.

**Database.** `push_tokens`.

**Also in this phase: Sentry** (moved from Phase 10), before real testing starts. Errors in requests and jobs, with personal data removed; free Developer plan; `SENTRY_DSN`. Test: cause an error and find it in Sentry with no personal data.

**Endpoints.** `POST /push-tokens`, `DELETE /push-tokens/{id}` (K11).

**App changes**
- EAS build setup, app icons, and the Google Maps key for Android.
- Register for push after permission. Open the right screen when a notification is tapped.

**How to test** (real devices)
1. Close the app, then send a request from the other phone: a push arrives and opens the ride.
2. Sign out: no more pushes.
3. Read a chat on screen: no push for it.

**Done when**
- Tokens that no longer work are removed.
- Nobody gets a push from someone they blocked.

**Prompt**

```text
Start Phase 13 (Native build and push) of the Karpool backend.

Read AGENTS.md, docs/architecture.md section 2, and Phase 13 in docs/plan.md. In the app read AGENTS.md, app.json,
src/services/notifications and src/features/notifications. Read the current Expo docs for the installed SDK: EAS
Build, push setup, notifications and maps. List the accounts needed and wait for my confirmation.

Build:
- push_tokens: one row per device, moved to the new user when someone else signs in on that phone, removed at
  sign-out.
- An Expo version of PushSender, sent by a job in batches. Check receipts and remove dead tokens.
- Pushes for every notification kind and for chat messages. No message text or address on the lock screen unless I
  agree.

App (../karpool): EAS setup, the Android map key restricted to our app, registration, and opening the ride or chat on
tap, also when the app was closed. Android first; iPhone when the Apple account is ready. Do not submit to a store.
Do not commit until I say so. Finish with test steps and wait.
```

---

## Phase 14: Launch readiness

**Goal.** Safe to give to strangers.

**Prerequisites.** Everything above that you decided to include. Terms and a privacy policy from a lawyer. Google Play Console and Apple accounts. Live Stripe and Twilio. Decide which items under "Later" in [decisions.md](decisions.md) must be ready, above all handling reports.

**Scope**
- Security review: permissions on every endpoint, limits, dependencies, secrets.
- Load test of matching and chat at the expected size.
- Alerts for errors, slow requests, failed jobs, spending and downtime. A backup restore, practised.
- A web page where someone can ask for their account to be deleted. Google Play requires it.
- Privacy: how long data is kept, data requests, store privacy forms.
- The app's release settings: support email, terms, privacy policy and download address.

**How to test.** A closed test with real people on real commutes, for at least two weeks.

**Done when.** No serious open issues from the review or the closed test, and you have approved the launch checklist.

**Prompt**

```text
Start Phase 14 (Launch readiness) of the Karpool backend.

Read AGENTS.md, all of docs/, and Phase 14 in docs/plan.md. Ask me which "Later" items in
docs/decisions.md to include. Do not fix anything
yet. First audit both repositories and give me a checklist ordered by risk: security, permissions on every endpoint,
privacy, store rules, cost limits, reliability, and anything the app says that is not true. Show evidence for each
point. Wait for me to choose.

Then do the agreed items one at a time, with tests, including the account deletion web page, a load test against
staging (never production) and a practised restore. Legal text comes from me; do not write it as final. Do not submit
to a store, switch to live keys or invite testers without my approval each time.
Finish with the launch checklist and what is left for me to do.
```
