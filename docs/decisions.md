# Decisions

Read this before proposing a change of direction. Add a row when something is decided; move a question up when it is answered.

## Decided

| Date | Decision | By |
|---|---|---|
| 2026-12-15 | US market first | Owner |
| 2026-12-16 | TypeScript, Express 5, Drizzle, PostgreSQL with PostGIS, pg-boss; one service, no microservices | Owner |
| 2026-12-16 | Neon hosts the database | Owner |
| 2026-12-22 | Neon from Phase 0, for development and tests; no Docker on the Mac. Go back to this if Neon costs too much time or too many tokens | Owner |
| 2026-12-16 | The backend is its own repository, not a monorepo | Owner |
| 2026-12-16 | Riders pay drivers directly. Karpool charges only for Prime. No Stripe Connect or payouts | Owner |
| 2026-12-16 | Prime status is separate from the payment provider | Owner |
| 2026-12-21 | MVP pool types are car and bike. Taxi is left for later (Q3) | Owner |
| 2026-12-21 | Riders and drivers need Prime, same plans, to post, request and accept. The server decides and returns `access` from `GET /subscriptions/me` (Q1). Free rides and trials: see 2026-12-22 | Owner |
| 2026-12-21 | Prime is a one-off purchase through Stripe Checkout in the browser, on iPhone and Android (Q2, Q7) | Owner |
| 2026-12-21 | A ride with a confirmed co-rider cannot be changed, only cancelled | Owner |
| 2026-12-21 | Drivers must add a vehicle, also during onboarding (Q4) | Owner |
| 2026-12-21 | A driver's commute rides are posted automatically, for the next 7 days. Extended to riders on 2026-12-22 | Owner |
| 2026-12-21 | Google sign-in is removed (Q5) | Owner |
| 2026-12-21 | Search and routes stay with OpenRouteService (Q6). Google allows storing coordinates for only 30 days | Owner |
| 2026-12-21 | SOS is "Call 911" and a text from the person's own phone. No SMS service is needed for it (Q8) | Owner |
| 2026-12-21 | People can message only with a waiting or accepted request, and for 7 days after the ride | Owner |
| 2026-12-21 | Both sides rate, 1 to 5 stars, within 7 days (Q10) | Owner |
| 2026-12-21 | Gender: female, male, non-binary, prefer not to say. It can be changed | Owner |
| 2026-12-21 | A phone number is shared only after acceptance, and only if the person turned sharing on | Owner |
| 2026-12-22 | Daily commute rides are posted automatically for **riders and drivers**, on the days they chose, when the switch is on (Q11) | Owner |
| 2026-12-22 | A rider never sees the driver's exact start or end, even after acceptance. They see the pickup point (Q12) | Owner |
| 2026-12-22 | New people get nothing free. Prime is a subscription they buy. Offers are thought about later (Q13) | Owner |
| 2026-12-22 | Refunds and handling reports come later (Q14, Q9) | Owner |
| 2026-12-26 | Free plans until the MVP; production-level plans (separate Neon production project, paid Render) at launch | Owner |
| 2026-12-26 | No list of allowed phone numbers on the hosted development server | Owner |
| 2026-12-26 | Build order: Phase 11 (Stripe), Phase 12 (email and SMS code), testing and fixes (with Sentry), then Phase 10 (hosting and S3), Phase 13, Phase 14. Hosting waits until the work that can be done on the Mac is finished, and S3 waits for the co-founder | Owner |

## Assumptions

Used in the plan unless you say otherwise.

| # | Assumption | Reason |
|---|---|---|
| A1 | Development uses Neon. Tests use a local Docker database (`npm run testdb:up`); Neon's `karpool_test` still works | Tests wipe data. From Phase 4 the suite took over 25 minutes against Neon (about 300 ms a call) and takes about 5 seconds locally. Chosen by the owner on 2026-12-23. Stop the Neon server when not working, to save free hours |
| A2 | PostgreSQL 18 on Neon and in CI | They must match, and the Neon project was created with 18 |
| A3 | CI tests against a `postgis/postgis:18-3.6` service container (the local Docker database builds PostGIS onto `postgres:18` instead, because that image has no Apple Silicon build) | It runs on GitHub, needs no Neon password, and uses no free hours |
| A4 | Contract changes add fields and do not remove them, and the mock keeps working | The app always runs without a server |
| A5 | A phase may edit the app repository, only for the changes listed in that phase | Each phase ends connected to the app |
| A6 | Ages under 18 are refused when a birth date is given | The app already does this. The field is optional |
| A7 | One reminder, an hour before departure, only to people on a confirmed ride | The app has a reminder kind but no rule |
| A8 | "New match" at most once a day per ride | Automatic rides would otherwise send many |
| A9 | Rides close 2 hours after starting, whatever their length | The app shows this time to the driver. A longer trip would close early; change both sides together if that happens |
| A10 | Matching uses 5 km from the route and 30 minutes | First values. Tune them with real use |
| A11 | A driver's approximate route line stays visible to riders, with 500 m hidden at both ends and no place names | Riders already see this before asking, and the map needs it. The pickup and drop are exact |
| A12 | A rider's daily rides are seat requests by car, 1 seat | The commute form has no vehicle choice for riders |
| A13 | The owner chose on 2026-12-23 to keep `open_line` at 500 m *along the road* from each end | On a winding street the visible line can start only about 145 m from home in a straight line. Phase 4's "never within 500 m of home" test therefore holds on a straight road and, on any road, means "never nearer than the open line's own ends". Revisit before launch: cut until the line is also a minimum straight-line distance away |
| A14 | In matching, the pickup is the nearest point on the driver's open line to the rider's start, and the drop is the nearest point *after* it | A route that passes the same area twice (out and back) then still puts the drop after the pickup. A rider heading back along the same road is matched on the first pass, with the detour in between, until a later phase picks the better pass |
| A15 | Matching leaves out a pair of rides with a waiting or accepted request between them. A declined, withdrawn or expired one can be asked again (done in Phase 5) | The request is already visible under Requests |
| A16 | `rating` is left out and `reviews` is 0 until Phase 6 stores ratings. A tier is never shown | Ratings show only from 3 of them |
| A17 | Seats are changed only by the requests module, under a lock on both rides taken in id order. The lock is `FOR NO KEY UPDATE` | Storing a notification checks the ride it points to. That check clashes with a full lock, so two simultaneous accepts could wait for each other (found by a test) |
| A18 | Blocking ends upcoming requests between two people without telling the blocked person. A confirmed seat is cancelled, and the other person gets the ordinary "seat cancelled" message. A ride that has started is left alone (S8) | The rule is never to say that someone was blocked |
| A19 | A waiting request whose ride is edited stays open if the two trips still fit, and the other person is told (`changed`). If they no longer fit, or the kind or vehicle changed, it closes as expired | S6 |
| A20 | Notifications are stored in the same transaction as the change, so a rolled-back change leaves none. Push is only logged until Phase 13, when it will send after the transaction ends | Avoids telling people about something that did not happen |
| A21 | A person cannot give up or remove a seat once the driver's departure time has passed, and a ride cannot be cancelled after departure with someone confirmed | "Until the ride leaves" in the contract and the plan |
| A22 | The saved pickup and drop are fixed when a request is sent, and updated only when an edit keeps the trips fitting | Both people must keep seeing what was agreed |
| A23 | A profile shows how many ratings a person has, and their average only from the third. "We didn't ride" is an answer but not a rating. Nobody ever sees who gave which rating | One or two stars would reveal who gave them |
| A24 | A ride nobody started closes 2 hours after it was due to leave, and one that started closes 2 hours after it started. It is `completed` if someone was confirmed, otherwise `expired`. It is closed at that time, not when the job ran | Matches the app's `AUTO_END_HOURS`, and keeps history honest |
| A25 | A daily ride nobody joined is deleted when it expires, so "Rides that didn't happen" is not filled with them | The app's mock does the same |
| A26 | The reminder goes out an hour before each person's own departure (a rider's pickup time can be later than the driver's departure) | The rider's ride has its own time |
| A27 | "New match" goes to the person whose ride fits a newly posted one, at most once a day per ride. It runs every 5 minutes and looks at rides posted in the last 15 | Daily rides are posted in bulk (A8) |
| A28 | The jobs run inside the server by default. Set `JOBS_IN_SERVER=false` and run `npm run worker` to run them alone. pg-boss uses its own schema, `pgboss`, and the direct database link. On Neon, a running server keeps the database awake (see architecture.md section 9) | One process is simplest while developing |
| A29 | A chat is writable with a waiting request, or with a confirmed ride that is upcoming or ended under 7 days ago. Blocking by either person closes it. Withdrawn, declined, cancelled or expired requests close it, and the chat stays readable | architecture.md section 10 |
| A30 | The person who blocked no longer sees the chat (404). The blocked person still sees it, read-only, with the usual "closed" message. Nobody is told about a block | "Never say that someone was blocked" |
| A31 | A person who deleted their account disappears from the other's chat list, and the chat answers 404 | Looks like they never existed, as on profiles |
| A32 | Sending is limited to 30 messages a minute per person (429). Messages are sorted by a database sequence, not by time | A timestamp can repeat; a sequence cannot |
| A33 | The socket carries events only. `notification.new` and `ride.changed` hold no content and go out after the transaction commits; the socket closes when the access token expires, and at once on sign-out. Events are held in memory, so a worker running in another process cannot send them until Redis or `LISTEN/NOTIFY` is added | Safe for one server, which is all there is for now |
| A34 | A payment is `pending`, `paid`, `declined` or `void`. Starting a checkout voids the person's earlier pending one (one open checkout per person, enforced by a unique index). Prime starts only when a report says `paid`, in the same transaction that marks it paid; the report is idempotent and takes a row lock | "Same payment twice grants once" and no Prime on the app's word |
| A35 | Money that was taken always becomes Prime, even if the checkout was replaced meanwhile (a late `paid` on a `void` payment grants once). A reported amount that differs from the stored one is refused with 400 and grants nothing | Losing a customer's money is worse than an extra checkout row |
| A36 | The test payment page is on this server at `/dev/pay/<ref>`. Its address uses the `Host` the app called, so a phone on the Wi-Fi can open it. The provider refuses to start in production. `GET /checkout/done` is a public web page that only says to go back to the app | No new setting; real Stripe comes in Phase 11 |
| A37 | Quote `tax` is `null` and `total` is before tax (K9). The test provider reports tax 0; Transactions shows total plus any tax the provider reported | Tax needs an address the app never asks for |
| A38 | Referral rewards are plans named `free-<weeks>` with `for_sale = false`, so a subscription built only from rewards still has `planId`, `name`, `weeks` and `endsAt`. A friend counts on their first paid purchase; the referrer's milestones (1, 3, 5, 10 friends = 1, 4, 26, 52 weeks) pay once each, under a per-referrer lock. Using each other's codes is refused. Redeeming is limited to 20 tries an hour | Matches the mock; stops loops and code guessing |
| A39 | Photos are cleaned **when the file arrives**, not when it is saved: it is read as an image whatever its label says (JPEG, PNG or WebP only), turned upright, cut to 800 px (profile photo) or 1600 px (car) on the longest side, flattened onto white and saved as a plain JPEG. That drops all metadata, location included. Saving an address then only checks it is the person's own, sent and unused | The app shows a photo as soon as it is sent (before the profile is saved), so what is served must already be clean. With S3 in Phase 10 the same step moves to a function that runs after the file lands |
| A40 | The app stores `/photos/<name>` (a path), never a full address. The app adds the address of the server it uses. `/photos/<name>` is public and redirects to a short-lived signed file address | The router changes the Mac's address; a stored full address would break every picture. Names are 192 random bits and are only given to people allowed to see the photo (the car photo only to a confirmed rider). Blocking hides both photos |
| A41 | A vehicle sent **without** a photo has none (the app always sends the whole vehicle). A removed vehicle, a replaced photo and a closed account all delete the old file. Photos sent but never saved are deleted after a day by the daily job. 30 addresses an hour per person. A photo is 5 MB at most | Nothing is left behind. `POST /uploads` takes an optional `kind` (`profile` or `vehicle`, default vehicle): a profile photo is a small circle, so 800 px is enough, and a photo sent for one cannot be saved as the other |
| A42 | The Stripe webhook is handled **inside the request**, not in a job. It is one local database step with no outside call, so there is nothing to lose between "received" and "done". Each message id is stored in `webhook_events` (`received`, `processed`, `ignored`, `rejected`); a copy is answered `200` without being done again, and `payments.report` is safe to repeat anyway, so two copies at the same moment still grant once. A message about an unknown or mismatched payment is `rejected` and answered `200`, because Stripe's retries cannot fix it. A failure on our side answers `500`, so Stripe retries | Simpler, and the result is the same as a job. Revisit if the webhook ever needs to call Stripe |
| A43 | Stripe is called through its web API with `fetch`, **no `stripe` npm package** (one fewer dependency to update). The provider is `src/providers/payments/stripe.ts`: one-time Checkout in USD, our price sent as `price_data` (no products to keep in the dashboard), billing address required, a `payment_customers` row per person (an id only; Stripe asks for name and address itself). The webhook signature is checked by hand: HMAC-SHA256 over `timestamp.rawBody`, any of the `v1` values, constant-time, five minutes of tolerance | The owner chose to skip the Stripe command-line tool and the package |
| A44 | **The return page confirms the payment.** `/checkout/done?session_id=…` asks Stripe what happened and then runs the same `report` as the webhook, so Prime turns on even before a webhook arrives (and on a Mac Stripe cannot reach). Only a `paid` session grants Prime; a bank payment still on its way waits for `async_payment_succeeded`; `async_payment_failed` ends it. Money taken on a checkout that a newer one voided still becomes Prime, once | Phase 11 is built before hosting, so the webhook cannot be the only way |
| A45 | Sales tax is a switch, `STRIPE_TAX=true`, off by default. On, Stripe Tax adds tax on top of our price (`tax_behavior: exclusive`, tax code `txcd_10103000`, "SaaS, personal use", **to be confirmed with an accountant**). We store `total_details.amount_tax`; `GET /transactions` shows price plus tax. Stripe refuses it until the head office address is saved in the dashboard (checked 2026-12-26) | Tax needs the co-founder's Stripe settings |
| A46 | Closing a Karpool account does not delete the person's Stripe customer. Stripe holds their billing address and email after a purchase. **Before launch:** delete the customer in Stripe when an account is closed, and say so in the privacy policy | Found while building Phase 11; not built yet |
| A47 | **Phase 12 is email only.** Twilio (real SMS) moves to its own phase, 12b, because the owner has no Twilio account yet and a US test phone is needed. Sign-in codes stay in the server log until then | Owner, 2026-12-26 |
| A48 | The work-email code is sent **during the request, with up to two quick retries**, not by a background job. A job would keep the 4-digit code in plain text in the queue. If Resend still fails, the person sees 502 "We could not send the email. Try again in a minute." and asks again. Retries are only for network errors, 429 and 5xx, and all tries of one email share one `Idempotency-Key`, so a lost answer cannot send it twice | A code in a job row is a leak; a retry by the person is cheap |
| A49 | Owner's controls in front of Resend: `MAIL_DAILY_CAP` (default 90, all people together, counted in PostgreSQL; 503 when reached; Resend's free plan is 100 a day) and `MAIL_PAUSED=true` (503, no sending). Logs hold only the reason in words, never Resend's message, because it can repeat the recipient's address | A flood of fake sign-ups must not use up the plan |
| A50 | Until our own domain is verified in Resend, `EMAIL_FROM` is `Karpool <onboarding@resend.dev>` and Resend delivers only to the address the Resend account was made with. The owner's `postman.ct.ws` is a free subdomain and probably cannot hold the DNS records Resend needs. Buy a domain before launch | Resend's rules |

## To decide before Phase 5

Nothing yet.

## Open questions

None. Every phase asks about its own details before it starts.

## Later

Wanted, but not planned now. No phase builds these.

| What | Note |
|---|---|
| Refunds (Q14) | Until it is built, a refund made in Stripe does not end Prime |
| Handling reports (Q9) | The app's report form works and reports are saved. Nobody is alerted, and there is no tool to read them or suspend someone. Decide before the app is public, because stores expect action on reports |
| Offers, vouchers and company codes | An idea, not designed: sell to companies, and their employees enter a code to get Prime. The app already has a code box in onboarding, and `entitlements` can hold Prime from any source, so nothing built now stands in the way |
| Free trial or free rides | The contract's `access` field allows adding them without an app update |

### Q7: Prime on iPhone

Decided on 2026-12-21: Stripe Checkout in the browser. The facts below were checked on 2026-12-16. Check again before Phase 11, because this is still in court.

- Apple's guideline 3.1.1(a) says apps on the **US storefront** may include buttons and links to other ways to pay, with no special entitlement.
- An appeals court ruled in December 2025 that Apple may charge some commission on such purchases. Apple has proposed up to 15%. The rate is not final.
- Guideline 3.1.3(e) **requires** other payment methods for services used outside the app. Prime might be argued to fit, but it unlocks a feature inside the app, so Apple could refuse.
- Google Play in the US also allows other payment methods. News sites report a service fee since October 2026; check Google's own policy.

| Option | For | Against |
|---|---|---|
| Stripe Checkout in the browser (**chosen**) | Follows 3.1.1(a) as written; one system for both platforms | A commission may come; US only |
| Stripe inside the app | Smoothest | Depends on Apple accepting the 3.1.3(e) argument |
| Apple in-app purchase | No review risk | Apple's fee; a second system |

### Legal points to raise with a lawyer

- Cost sharing: whether paid carpooling stays outside ride-hailing rules in each launch state. The 70¢-a-mile cap in the app is meant to help.
- Insurance, and who is responsible in an accident.
- Terms of use and a privacy policy. Both app stores need them, and the app has placeholders.
