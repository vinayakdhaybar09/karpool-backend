# Architecture

The target design. Each phase builds its part; update this file when the code differs from it.

## 1. Shape

One Node.js process serves REST and WebSockets and runs background jobs. PostgreSQL is the only data store.

```
Expo app ──HTTPS──> Express 5 ──> module service ──> Drizzle ──> PostgreSQL + PostGIS
         ──WSS────> ws                 │                              ▲
                                       ├──> provider interfaces       │
                                       └──> pg-boss jobs ─────────────┘
```

- **Modular monolith.** A module owns its tables. Other modules call its service and never query its tables.
- **Providers.** Every outside service sits behind an interface with a local version, so development and tests need no account.
- **Jobs can move out later.** `src/worker.ts` can run in the same process or alone.

| Module | Owns |
|---|---|
| `auth` | Codes, sessions |
| `users` | Users, profile details, vehicles, emergency contacts, deletion |
| `companies` | Companies, domains, work emails |
| `commutes` | Commutes, automatic rides |
| `places` | Search, reverse lookup, routes |
| `rides` | Rides, start, end |
| `matching` | Nothing. Reads through queries it shares with `rides` |
| `requests` | Requests, seats, confirmed co-riders, ratings |
| `safety` | Blocks, reports |
| `notifications` | Notifications, push tokens |
| `chat` | Conversations, messages, sockets |
| `prime` | Plans, access, entitlements |
| `payments` | Checkout, payments, webhooks |
| `referrals` | Codes, rewards |
| `uploads` | Photos |

## 2. Providers

| Interface | Local version (no account) | Real version | Phase |
|---|---|---|---|
| `SmsVerifier` | Code stored hashed and printed in the server log | Twilio Verify | 1 → 12 |
| `Mailer` | Email printed in the server log | Resend (`MAIL_PROVIDER=resend`), behind a guard with a daily cap and a pause switch | 2 → 12 |
| `RoutingProvider` | Saved real road lines for the sample trips, a generated line elsewhere | OpenRouteService | 3 |
| `PlacesProvider` | Fixed list of Bay Area places | OpenRouteService | 3 |
| `PaymentProvider` | A page on the server with Pay and Decline buttons | Stripe Checkout (`PAYMENT_PROVIDER=stripe`, test key) | 8 → 11 |
| `FileStore` | Files on disk | AWS S3 | 9 → 10 |
| `PushSender` | Logs the push | Expo Push | 5 → 13 |

The server refuses to start in production with a local provider.

## 3. Data model

All ids are UUIDs. All tables have `created_at`; changing ones have `updated_at`. Timestamps are `timestamptz`.

| Table | Main columns | Phase |
|---|---|---|
| `users` | `phone` (unique, E.164), names, `gender`, `commute_role`, `company_id`, `company_name` (chosen; verified only with a work email), `photo_key`, `time_zone`, `terms_accepted_at`, `terms_version`, `last_active_at`, `deleted_at` | 1 |
| `sessions` | `user_id`, `refresh_hash`, `previous_hash`, `expires_at`, `revoked_at` | 1 |
| `verification_codes` | `purpose` (sms, work_email), `target`, `code_hash`, `attempts`, `expires_at` | 1 |
| `rate_limits` | `key`, `window_start`, `count` | 1 |
| `profiles` | `designation`, `skills[]`, `interests[]`, `birth_date`, `linkedin`, `show_phone` | 2 |
| `vehicles` | `user_id` + `type` (unique), `model`, `plate`, `state`, `fuel`, `color`, `insurance_until`, `photo_key` | 2 |
| `emergency_contacts` | `user_id` (unique), `name`, `relationship`, `phone` | 2 |
| `companies`, `company_domains` | `name`; `domain` (unique) | 2 |
| `work_emails` | `user_id` (unique), `email` (unique), `company_id`, `verified_at` | 2 |
| `commutes` | `user_id` (unique), `home`, `office`, times, `days[]`, `time_zone`, `seats`, `price_cents` (null: suggested), `morning_on`, `evening_on` | 2 |
| `route_options` | `user_id`, `line`, `distance_m`, `duration_s`, `via`, `roads`, `expires_at` | 3 |
| `rides` | `user_id`, `kind`, `pool_type`, `status` (upcoming, completed, expired, cancelled), places and points, `via_points`, `line`, `open_line`, `distance_m`, `duration_s`, `via`, `roads`, `depart_at`, `started_at`, `ended_at`, `seats`, `seats_left`, `price_cents`, `commute_date`, `commute_leg`, `edited` | 3 |
| `plans`, `entitlements` | See section 7 | 3 |
| `blocks` | `blocker_id` + `blocked_id` (unique) | 4 |
| `reports` | `reporter_id`, `reported_id`, `reason`, `details`, `status` | 4 |
| `ride_requests` | `offer_ride_id`, `seek_ride_id`, `sent_by` (driver, rider), `status`, `close_reason`, `cancelled_by`, `seats`, `price_cents`, `pickup`, `drop` | 5 |
| `notifications` | `user_id`, `kind`, `ride_id`, `title`, `message`, `dedupe_key` (unique), `read_at` | 5 |
| `ratings` | `request_id` + `rater_id` (unique), `rated_id`, `stars` (null: did not ride) | 6 |
| `conversations`, `conversation_members`, `messages` | Unique pair of users; `last_read_at`; `client_id` | 7 |
| `payments`, `referral_codes`, `referrals`, `referral_rewards` | See section 7 | 8 |
| `uploads` | `user_id`, `key`, `kind`, `status` | 9 |
| `payment_customers` | `(user_id, provider)` primary key, the provider's customer id | 11 |
| `webhook_events` | The provider's message id (primary key), type, status `received`, `processed`, `ignored` or `rejected` | 11 |
| `push_tokens` | Expo token per device | 13 |

Notes:

- Points and lines use `geography` in SRID 4326, so distances are in meters. Drizzle has no built-in line type, so one custom column type covers it.
- `line` is the full route. `open_line` is the same line with 500 m cut off both ends (30% of the length on a short trip). **Matching, pickup and drop use only `open_line`**, so a driver's home never leaks. See section 5.
- GiST indexes on `open_line`, `from_point` and `to_point`, plus one on `(status, kind, pool_type, depart_at)`.
- Unique rules in the database, not only in code: one open request per pair of rides, one accepted driver per seat request, one automatic ride per person, date and leg.
- Places are stored as JSON (`id`, `name`, `address`) beside the point.

## 4. Sign-in

- Access token: JWT, 15 minutes, holding only the user id and session id. Refresh token: random, 60 days, stored hashed.
- Every refresh issues a new pair. Using an old refresh token again ends the session. The token just replaced is accepted for 30 seconds, because a phone can lose the reply. A token starts with its session id, and the next one is derived from it with the secret, so a repeated refresh gets the same answer. The app shares one refresh between requests that fail together.
- Each request also checks that the session is still open. This makes sign-out, suspension and deletion work at once, as the contract requires.
- Codes are 4 digits, last 10 minutes and allow 5 attempts. Sending is limited to once in 30 seconds (an early repeat sends nothing and keeps the code), then 5 an hour for a number and 20 for an IP address. Checking is limited to 15 an hour for a number and 60 for an address. The limits matter more than usual because 4 digits are easy to guess.
- **A wrong code is 400, not 401.** The app treats 401 as "the session is over".
- Checking the code also records that the person accepted the terms, because the phone screen says so.
- A development sign-in code never works when `NODE_ENV=production`.

## 5. Matching

Input: one of your rides. Output: rides of the opposite kind.

1. **Filter:** upcoming, not started, enough seats, not yours, not blocked either way, no open request between the two rides. An offer matches its own vehicle type. A seat request uses the `poolType` in the query.
2. **Near the route:** the rider's start and end are both within 5 km of the driver's line (`ST_DWithin`).
3. **Right direction:** the drop comes after the pickup along the line (`ST_LineLocatePoint`).
4. **Right time:** the driver reaches the pickup within 30 minutes of the rider's time.
5. **Pickup and drop:** the nearest points on `open_line` (`ST_ClosestPoint`). Names come from the road names saved with the route. `at` is the departure plus the share of the route's duration.

The distances and times are constants in `src/modules/matching/limits.ts`. The app sorts. The drop is the nearest point on what is left of the open line after the pickup, so a route that passes the same area twice still gives a drop after its pickup. Matches do not yet leave out a pair with an open request between them; Phase 5 adds that. Bike matches require both people to have a verified work email.

**What each person sees**

| | Rider looking at a driver | Driver looking at a rider |
|---|---|---|
| Before acceptance | `open_line`, and its ends as `area: true` with no name | Pickup and drop only |
| After acceptance | The same. The driver's exact start and end are never shown | Pickup and drop only |
| `distanceM` | From the viewer's own start or end | From the viewer's own start or end |
| `pricePerSeat` | The driver's price | The driver's own price |

## 6. Places and routes

- `POST /routes` returns up to 3 routes. Each keeps `id` as "0", "1" or "2", because `RouteMap.tsx` does arithmetic on it, and adds a `routeToken`. `POST /rides` sends the token, so the server uses its own copy of the line and distance.
- `PATCH /rides/{id}` without a token keeps the saved route if start, end and via points did not change. Otherwise it is refused.
- Identical route requests are cached. The free OpenRouteService plan allows 2,000 directions a day and 40 a minute.
- Place searches contain coordinates in the address. Request logs keep the path only, never the query.
- The cache is in memory, so it starts empty after a restart and is not shared between servers.
- A `routeToken` is a row in `route_options`. It works for 24 hours, for its owner, and only for the same stops.
- Without `ORS_API_KEY`, routes and places are local stand-ins and routes carry `sample: true`. Production refuses to start without the key.
- A cancelled ride is kept as `cancelled` and listed nowhere. Deleting the account removes the person's rides and route options.

## 7. Access, Prime and payments

Three questions are kept apart:

| Question | Answered by |
|---|---|
| May this person post, request and accept? | `prime.access(userId)` → `{ allowed, note }` |
| Do they have Prime? | `entitlements` (`user_id`, `starts_at`, `ends_at`, `source`: purchase, referral, support) |
| How was it paid? | `payments`, with a `provider` column |

`access()` allows anyone with Prime, however they got it. Riders and drivers follow the same rule. There are no free rides or trials. Every refusal is **402**, which makes the app offer Prime.

- **Checked when** posting a ride, sending a request, accepting one, and posting commute rides. Not checked again for the sender when the other person accepts.
- **Buying again** adds the new weeks after the current end date.
- Nothing outside `payments` knows the payment provider. Another way to sell Prime on iPhone would change only that module.

**Purchase flow.** `POST /subscriptions/checkout` returns a web address, and the app opens it in the browser. The payment provider tells the server when it is paid, and only then does Prime start. Meanwhile the app asks `GET /subscriptions/me` every 5 seconds and finishes when `endsAt` changes. The local provider uses a page on the server in the same way, so the app needs no special case.

**How it is built (Phase 8).** `PaymentProvider` (`src/providers/payments`) has one method, `createCheckout`; results come back through `payments.report({ ref, outcome, amountCents })`, the same call a Stripe webhook will make. The local provider serves `/dev/pay/<ref>` (Pay and Decline) and refuses to exist in production. A payment row is `pending`, `paid`, `declined` or `void`; one pending per person (unique index), and a new checkout voids the old. `report` locks the payment row, checks the amount, marks it paid and calls `prime.grant(…, tx)` in one transaction; the daily rides are posted after it commits. Referral rewards are `free-<weeks>` plans that are not for sale, so a subscription made only of rewards still fits the contract. Referrals count on the friend's first paid purchase, under a per-referrer advisory lock.

**Stripe (Phase 11).** `PAYMENT_PROVIDER=stripe` switches `src/providers/payments/stripe.ts` on; the interface gained `createCustomer`, `verify(ref)` and `webhook.read(raw, signature)`. Nothing outside the payments module changed. Two paths end in the same `report` call: (1) the person returns to `/checkout/done?session_id=…`, and `confirm` asks Stripe; (2) Stripe posts to `POST /webhooks/stripe`, mounted before the JSON reader because the signature covers the exact bytes. Both are safe to repeat and to run at the same moment, because `report` locks the payment row. The amount Stripe took before tax must equal our price, or nothing is granted. Refund and dispute messages are only logged (Q14). A live key is refused outside production, and the local provider is refused in production (`config.ts`, `local.ts`).

Seat fares are never stored as payments. `price_cents` on a request is information for the two people.

## 8. Requests and rides

```
waiting ──> accepted ──> cancelled
   ├──────> declined
   ├──────> withdrawn
   └──────> expired (the ride left, or an edit means the trips no longer fit)
```

- `sent_by` says who asked, and the other person answers. The API turns this into `direction`, `status`, `reason` and `cancelledBy` for whoever is asking (see [frontend-analysis.md](frontend-analysis.md), section 5.1).
- **Accepting** locks both rides, always in id order. It checks seats, that neither ride has started, the driver's vehicle, and access. It then changes both rides, saves the price, and closes requests that can no longer happen, in one transaction.
- **A confirmed ride cannot be changed,** only cancelled. While requests are only waiting, edits are allowed and those people are told.
- **Cancelling** frees the other person's ride and tells them. The ride is marked, not deleted, and leaves all lists. It is refused once the ride has started, or after departure with someone confirmed.
- **Starting:** driver only, with a confirmed rider, within 30 minutes of departure. Applies to every rider's ride too.
- **Ending:** by the driver, or automatically 2 hours after the start. A ride never started closes 2 hours after departure: `completed` if someone was confirmed, otherwise `expired`.
- **One module owns seats.** Only `modules/requests` changes `seats_left` and a seat request's price, always under a lock on both rides taken in id order (`FOR NO KEY UPDATE`). Rides, safety and accounts call it through small hook objects handed in by `app.ts`, because the requests module needs the rides service and cannot be passed to it directly.
- **Two rules live in the database:** one open request per pair of rides, and one accepted driver per seat request (partial unique indexes), so simultaneous taps cannot break them.
- **Closing by itself.** When a seat is accepted, the rider's other waiting requests close with `found_ride` and, if the car is full, the driver's with `ride_full`. The status each person sees comes from one pure function, `requests/view.ts`.
- **Notifications** are written in the same transaction as the change, through one `notify()` that then asks the `PushSender` (a log line until Phase 13). The message and `rideId` always belong to the reader.
- **Plate, model and colour** go to a rider only after acceptance. **The phone number** goes to either side only after acceptance, only if `show_phone` is on, and only until the ride is over.

## 9. Background jobs

| Job | When | Phase |
|---|---|---|
| Post commute rides | Hourly, for the next 7 days, in the commute's time zone | 6 |
| Close rides and expire requests | Every minute | 6 |
| Ride reminders | Every minute; one reminder an hour before departure, to confirmed people | 6 |
| Tell people about new matches | After a ride is posted; at most one per ride a day | 6 |
| Clean up codes, route options, sessions, old uploads | Daily | 6 |
| Send email, send push | On demand, with retries | 12, 13 |

Jobs must be safe to run twice.

**Commute rides** are also posted straight after anything that allows them: saving the commute, changing role, adding a vehicle, verifying a work email, or getting Prime in any way. The app reloads its rides at once and expects them there.

- They are posted for riders and drivers, on the chosen days, for each switch that is on (morning, evening).
- Everyone needs access. **Drivers** post offers and need a vehicle: a car if there is one, otherwise a motorcycle with a verified work email and 1 seat. **Riders** post seat requests by car, with 1 seat and no price.
- Changing the commute replaces rides nobody has asked about. It leaves alone rides with an open request, rides the person edited, and rides they cancelled.
- The road line is fetched once per direction and reused. If the map service fails, the job tries again later and never invents a line.
- Unused ones are deleted when they expire, so they do not fill "Rides that didn't happen".

**How it is built (Phase 6).** Each job is a plain function in `src/jobs/index.ts` that returns counts, so tests and `npm run job` call it directly. `src/worker.ts` hands them to pg-boss (schema `pgboss`, one queue per job, policy `exclusive` so a slow run never piles up, two retries). Starting a ride, ending it and the closing job all lock the driver's ride and every confirmed rider's ride in id order and read the seats again under the lock, so ending by hand at the moment the job runs closes the trip once. Ratings are in `ratings` (one row per person per request, `stars` null for "We didn't ride"); the average is shown from the third rating (A23). Each direction's road is kept in `commute_routes` and reused until the two ends change.

**Neon.** pg-boss polls the database, which stops Neon's free plan from sleeping: 100 compute hours a month at the smallest size (0.25) is about 400 hours, or 17 days of non-stop use. Development uses Neon too, so stop the server when you are not working on it. pg-boss and migrations use Neon's direct connection; the API uses the pooled one.

## 10. Chat

- One conversation per pair of people. Writing is allowed with a waiting request, or a shared ride that is upcoming or ended less than 7 days ago. Otherwise the chat can be read (`canSend: false`).
- `context` is the viewer's own ride, "Start → End", so neither person learns the other's addresses. It has no date, because "Tomorrow" would soon be wrong.
- The app connects to `/ws` and sends its access token as the first message, never in the URL.
- Server events: `message.new`, `conversation.read`, `notification.new`, `ride.changed`. Sending uses REST, so there is one code path and retries are safe.
- Connections are held in memory, which is correct for one server. Running several needs PostgreSQL `LISTEN/NOTIFY` or Redis. Jobs run in the server process by default, so their events reach open apps; a separate `npm run worker` cannot send them yet.
- **How it is built (Phase 7).** `conversations` has one row per pair, with the two ids stored in order (a check and a unique key), so two people starting a chat together get one. `conversation_members` holds each person's own ride (the title) and how far they have read, as the `seq` of a message. `messages` are ordered by `seq`; paging asks for the ones before a message id. A repeated `clientId` from the same sender returns the first message (a partial unique index). Who may write is worked out by one query over requests and rides, shared by `canSend` and sending.
- **Events** are queued with `afterCommit` while a transaction runs and sent after it commits, so an app never asks again before the change is visible. Sockets sign in with their first message, are pinged every 30 seconds, closed at token expiry (the app renews and reconnects), at sign-out, and for sending too much (more than 20 messages in 10 seconds, or over 4 KB).

## 11. Photos

- `POST /uploads` returns `uploadUrl` (where to send the file) and `url` (what to save). The app saves `url` on the profile or vehicle.
- `url` is a permanent address on this server with a random name, `/photos/<name>`. It redirects to a short-lived storage address. The app stores the address on the phone, so an address that expired would break the picture.
- When it is saved, the server checks that the file is the person's own, reads the image, makes it smaller, and removes hidden data such as location.
- An empty `photoUrl` removes the photo.
- **How it is built (Phase 9).** `FileStore` (`src/providers/files`) is shaped like S3 with presigned addresses; the local version keeps files in `STORAGE_DIR` (default `./storage`) and signs its own `PUT /uploads/<key>` and `GET /files/<key>` addresses (HMAC with the server secret, 15 and 5 minutes). It refuses production. `uploads` rows go `pending` (address given) → `ready` (file arrived and was cleaned) → `used` (saved on a profile or vehicle), and users and vehicles keep only the key (`photo_key`). The server returns `/photos/<key>`; the app adds the server's address. Saving takes a row lock on the upload, so two saves cannot take the same photo. Files are removed after commit, and anything missed is caught by the daily clean-up.
- **Who sees what.** Profile photos come with matches, requests, ride people, chats and profile pages, which already hide blocked people; on a confirmed seat a block hides the photos too. The car photo is only on `GET /rides/{rideId}/people`, for a rider whose seat is accepted.

## 12. Deleting an account

Refused with 409 during a ride that has started. Otherwise: cancel upcoming rides and tell co-riders, end sessions, and remove personal data, photos, vehicles, contact and commute. Reports about safety are kept. Other people's chats stay, with the name "Deleted account" and no way to write.

## 13. API rules

- Errors are `{ "status": 400, "message": "Text the user can read" }`. The app shows `message` directly.
- 400 invalid or wrong code, 401 session over, 402 needs Prime, 403 not allowed, 404 gone or not yours, 409 not possible now, 413 file too large, 429 too many.
- Successful replies with nothing to say return `{}`.
- Posting the same ride twice within a minute returns the first one, because people tap again on a slow connection. A repeated request between the same two rides also returns the first.
- Lists return the newest 200 items until paging is needed. Request bodies are limited to 1 MB.
