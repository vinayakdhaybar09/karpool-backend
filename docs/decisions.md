# Decisions

Read this before proposing a change of direction. Add a row when something is decided; move a question up when it is answered.

## Decided

| Date | Decision | By |
|---|---|---|
| 2026-12-15 | US market first | Owner |
| 2026-12-16 | TypeScript, Express 5, Drizzle, PostgreSQL with PostGIS, pg-boss; one service, no microservices | Owner |
| 2026-12-16 | Neon hosts the database | Owner |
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
| 2026-12-22 | New people get nothing free by default. Karpool sells to **companies**, and their employees enter a code to get Prime (Q13) | Owner |
| 2026-12-22 | Refunds and handling reports come later (Q14, Q9) | Owner |

## Assumptions

Used in the plan unless you say otherwise.

| # | Assumption | Reason |
|---|---|---|
| A1 | Docker PostgreSQL for development and tests; Neon from Phase 10 | Tests wipe data, and pg-boss would use up Neon's free hours. Neon can be used earlier through `DATABASE_URL` |
| A2 | PostgreSQL 17 in both places | Local and cloud must match. **Choose 17 when creating the Neon project** |
| A3 | Docker image `imresamu/postgis:17-3.5` | The official `postgis/postgis` image has no build for Apple Silicon, which this Mac uses |
| A4 | Contract changes add fields and do not remove them, and the mock keeps working | The app always runs without a server |
| A5 | A phase may edit the app repository, only for the changes listed in that phase | Each phase ends connected to the app |
| A6 | Ages under 18 are refused when a birth date is given | The app already does this. The field is optional |
| A7 | One reminder, an hour before departure, only to people on a confirmed ride | The app has a reminder kind but no rule |
| A8 | "New match" at most once a day per ride | Automatic rides would otherwise send many |
| A9 | Rides close 2 hours after starting, whatever their length | The app shows this time to the driver. A longer trip would close early; change both sides together if that happens |
| A10 | Matching uses 5 km from the route and 30 minutes | First values. Tune them with real use |
| A11 | A driver's approximate route line stays visible to riders, with 500 m hidden at both ends and no place names | Riders already see this before asking, and the map needs it. The pickup and drop are exact |
| A12 | A rider's daily rides are seat requests by car, 1 seat | The commute form has no vehicle choice for riders |

## Open questions

Only one is left, and it does not block Phases 0 to 7.

| # | Question | Needed before | Suggestion |
|---|---|---|---|
| Q15 | **How do company codes work?** One code for the whole company or one for each employee; how many weeks; and whether a work email is required | 8 | One code for each company, with a number of weeks, a maximum number of people and an end date. The person must verify a work email at that company before Prime starts, so a leaked code is useless to others. How the company pays Karpool stays outside the app |

## Later

Wanted, but not planned now. No phase builds these.

| What | Note |
|---|---|
| Refunds (Q14) | Until it is built, a refund made in Stripe does not end Prime |
| Handling reports (Q9) | The app's report form works and reports are saved. Nobody is alerted, and there is no tool to read them or suspend someone. Decide before the app is public, because stores expect action on reports |
| Free trial or free rides | Replaced by company codes. The contract's `access` field allows adding them without an app update |
| Company dashboard | Codes are made with a script at first |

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
