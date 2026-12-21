# Frontend analysis

What the Karpool app does today, read from its code on 2026-12-22 at commit `042ea17`, branch `frontend-gaps`. The code is the source of truth. This replaces the analysis of `1c8de58` from 2026-12-16.

Paths are inside the app repository, `../karpool`.

## 1. Summary

- **The app is ready for a backend.** The booking flow is complete: request, accept, decline, withdraw, cancel, start, end and rate. The profile saves to the server and comes back after sign-in.
- The contract has **50 operations on 43 paths** (38 before). Regenerating it gives identical files, so it matches the app's code.
- The app already has the switch to a real server (`EXPO_PUBLIC_API_URL`), the sign-in header, readable errors and sign-out on an expired session.
- **Checked:** type checks, lint and all 25 app tests pass. **Not checked:** the gap document says nobody had run this version on a phone, and neither have I, so no screen is confirmed by eye.
- **Not merged:** the work is on `frontend-gaps`, 6 commits ahead of `main`.

What the backend still needs from the app is small: 12 contract additions (section 4) and a few text and logic fixes (section 6). None needs a new screen; one adds a code box to the Prime screen.

## 2. What changed since the first analysis

| Area | Before | Now |
|---|---|---|
| Requests | Could only be sent | Sent and received, 6 statuses, accept, decline, withdraw, cancel a seat |
| Ride page | None | Co-riders, plate, call, message, map, timeline, emergency buttons |
| Ride progress | None | The driver starts and ends the ride; it closes by itself after 2 hours |
| Ratings | Shown, never collected | 1 to 5 stars, or "We didn't ride", within 7 days |
| Profile | Only on the phone | Every edit is saved; signing in again restores it |
| Driver's commute | No seats or price | Seats, price and two switches; the mock posts the next 7 days |
| Prime | Riders paid per request, inside the app | Riders **and drivers** need access, decided by the server. One-off purchase in the browser |
| Pool types | Car, bike, taxi | Car and bike. Taxi is out of the MVP |
| Google sign-in | A step in onboarding | Removed |
| Vehicle | Optional | Required for drivers, with its own onboarding step |
| Ids | One id for a person and a match | `match.id` is the other person's ride; `personId` is the person |
| Privacy | Exact homes sent to strangers | Riders' homes are never sent. Drivers' ends are blurred until accepted (from Phase 5: always) |
| SOS | Described, not built | "Call 911" and a ready-written text, sent from the person's own phone |
| Account deletion | None | Under Privacy and safety |
| Photos | Local file path | Upload step with progress and retry. **Never run against a real server** |
| Old app versions | None | `GET /app/config` can require an update |

## 3. Features and what each needs from the server

| Area | Screens (`src/app`) | Server work |
|---|---|---|
| Sign-in | `(auth)/phone`, `otp` | Codes, sessions, record that the person accepted the terms and is 18 or older |
| Onboarding | `name`, `role`, `commute`, `vehicle` (drivers), `work-email`, `location` | Profile and commute are sent at the end. The invite code, vehicle and work email are sent during it |
| Home | `(tabs)/index`, `match/[id]` | Rides, matches, requests, pool counts |
| Rides | `ride/new`, `ride/route`, `ride/[id]`, `ride/[id]/edit`, `rides/history`, `(tabs)/rides`, `commute/edit` | Rides, routes, confirmed co-riders, start, end, rating, commute |
| Chats | `(tabs)/chats`, `chat/[id]` | One chat per pair. Asked for every 5 s and 3 s today |
| People | `person/[id]`, `report/[id]`, `settings/blocked` | Public profile, blocks, reports |
| Notifications | `notifications` | 8 kinds. Tapping one opens its ride |
| Prime | `prime/*`, `profile/transactions` | Plans, quote, Stripe Checkout, access |
| Invite | `invite` | Code, milestones, redeeming |
| Profile and safety | `profile/*` | Details, vehicles, emergency contact, deletion |
| Company offers | `offers/*` | Nothing. Hidden from the Profile tab |

## 4. Contract additions

Everything here adds to the contract. Nothing is removed, so the mock keeps working.

| # | Addition | Why | Phase |
|---|---|---|---|
| K1 | `refreshToken` in the reply of `POST /auth/otp/verify`; new `POST /auth/refresh`; the app refreshes once on a 401 | Today any 401 signs the person out, so a 15-minute token would do it every 15 minutes | 1 |
| K2 | The app reads `GET /users/me` when it opens, and uses the reply of `PATCH /users/me` | It is read only right after sign-in, so changes made by the server or on a second phone are never seen | 2 |
| K3 | `POST /routes`, `POST /places/reverse`, and `lat` and `lon` on `GET /places/search` | The app calls OpenRouteService itself, with the key readable inside it | 3 |
| K4 | `routeToken` when posting or editing a ride; `distanceM` on a ride | The app sends its own line. The server must use its own to limit the price | 3 |
| K5 | Notification kind `changed` | Edit ride promises "They will be told about the change", but no kind exists. The app already shows a bell for a kind it does not know | 5 |
| K6 | `rating`, `reviews` and `completedRides` on `GET /users/me` | "How riders see you" always shows "New" and "0 reviews" (`PreviewTab.tsx`) | 6 |
| K7 | `clientId` on a message, `before` and `limit` on messages, `POST /conversations/{id}/read`, a WebSocket | Safe retries, long chats, no polling | 7 |
| K8 | `GET /transactions` | The Transactions screen can only show the current plan | 8 |
| K9 | `tax` in a quote may be `null`, shown as "Added at checkout" | Sales tax depends on an address the app never asks for. Stripe asks for it on its page | 8 |
| K10 | `photoUrl` on matches, chats and the confirmed driver's vehicle | Photos can be uploaded, but only the profile page can show one. The vehicle photo says "Riders spot you faster at pickup", and riders never get it | 9 |
| K11 | `POST /push-tokens`, `DELETE /push-tokens/{id}` | Push | 13 |
| K12 | `POST /referrals/redeem` also accepts a company code, and its reply can say what happened (`kind`, `weeks`, `needsWorkEmail`) | Employees get Prime with a code. Today the box is only in onboarding, so existing users need one on the Prime screen | 8 |

## 5. Rules the server must hold

`tests/booking.test.ts` says "The real backend has to pass the same ones". Port those tests. The mock imitates **one** person, so the points below cannot be copied from it.

### 5.1 Both people see the same request

A request joins a driver's offer and a rider's seat request. Each person sees it from their own ride. `direction` is `sent` for the one who asked and `received` for the other.

Waiting, accepted, declined, withdrawn and expired look the same to both. The rest depend on who is looking:

| What happened | Person who caused it | The other person |
|---|---|---|
| Someone gave up the seat | `cancelled`, `cancelledBy: you` | `cancelled`, `cancelledBy: them` |
| The driver's car filled up | Driver: `withdrawn` if sent, `declined` if received; reason `ride_full` | Rider: `declined` if sent, `withdrawn` if received; reason `ride_full` |
| The rider found another driver | Rider: `withdrawn` if sent, `declined` if received; reason `found_ride` | Driver: `declined` if sent, `withdrawn` if received; **no reason** |

The last cell matters. `requestLabel()` shows `found_ride` as "**You** have a ride already", which would be wrong for the driver.

### 5.2 Rules the mock does not enforce

| # | Rule |
|---|---|
| S1 | The mock accepts any price, seat count, time and bike ride. The server checks all of them |
| S2 | Accepting changes **both** rides: the driver's seats go down, and the rider's ride has a driver. A rider can have only one |
| S3 | Starting and ending also apply to each rider's ride |
| S4 | The price agreed is saved when the seat is accepted |
| S5 | Cancelling a ride frees the other person: a rider's seat request opens again, a driver's seat comes back. Both are told |
| S6 | An edit that changes the kind or vehicle type closes waiting requests. So does one after which the two trips no longer fit |
| S7 | A vehicle cannot be removed while a rider is confirmed on an upcoming ride with it |
| S8 | Blocking during a ride that has started does not remove the seat or hide the plate. The mock does both. Someone in the car still needs the driver's details for the emergency text |
| S9 | Changing the company removes the work-email verification. The app does this only on the phone |
| S10 | Redeeming the same invite code twice is valid. The app sends it again when someone goes back a step, and a refusal would stop onboarding |
| S11 | `rating` is left out below 3 ratings, not only hidden by the app |

### 5.3 A privacy hole to avoid

Pickup is "the point on the driver's route nearest the rider's start". If the rider starts beyond the end of that line, the nearest point **is** the driver's home. A stranger could find it without sending a request, even though the line drawn on the map is cut by 500 m.

**The server works out pickup and drop on the cut line, never the full one.**

## 6. App text and logic to correct

| # | Problem | Where | Fix | Phase |
|---|---|---|---|---|
| F1 | A **rider's** commute does nothing. Home says "Rides show up here the day before they leave", and there are two switches, but only drivers' rides are posted | `CommuteSet.tsx`, `CommuteTab.tsx` | Post them for riders too, as seat requests. Same text and Prime button for both roles | 6 |
| F2 | "The day before" is wrong for drivers too: rides are posted 7 days ahead | `CommuteSet.tsx` | Change the text | 6 |
| F3 | A refused cancel always says "Try again in a moment", hiding the reason | `RideActionsSheet.tsx` | Show the server's message | 3 |
| F4 | Choosing another company after verifying still shows the tick | `WorkEmailScreen.tsx` | Solved by K2 | 2 |
| F5 | "Bike" is still used for motorcycle, with a bicycle icon | `VehiclesScreen.tsx`, `VehicleScreen.tsx` | Text and icon | 9 |
| F6 | After acceptance, the ride page and map show the rider the driver's exact start and end | mock `privateView()`, `RideTimeline.tsx` | Keep them rough, as before acceptance. Pickup and drop stay exact | 5 |

## 7. Calculations in the app

| Rule | Where | Server |
|---|---|---|
| Seat price: suggested 20¢ a mile, maximum miles × 70¢ ÷ seats, minimum half the suggestion and at least $1, 50¢ steps | `src/lib/pricing.ts` | Must repeat |
| Seats: car 1–4, bike 1. Departure at most 15 minutes ago | `NewRideScreen.tsx` | Must repeat |
| Same place: start and end under 200 m apart | Forms and mock server | Must repeat |
| Start window ±30 minutes, automatic end after 2 hours | `src/features/rides/timing.ts` | Must repeat, and keep in step |
| Personal email domains | `src/features/onboarding/schemas.ts` | Must repeat, with a longer list |
| Match order | `src/features/matching/sort.ts` | App only |
| Profile completion, 8 steps | `src/features/profile/completion.ts` | App only |

## 8. Not built, and not planned

Match filters, more than one seat per rider, live location, taxi, company offers, changing the phone number, written reviews, gold and platinum levels (the server leaves `tier` out), photos in chat. The full list is in section 6 of `../karpool/docs/frontend-gaps.md`.
