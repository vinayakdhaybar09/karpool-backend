# Accounts and keys

What to arrange, when it is needed, and what to copy. **Put keys in `.env` only.** Never commit them or paste them in chat.

Prices and limits were checked on 2026-12-16, except those marked "check". Confirm them when you sign up.

## Start now

These are needed first or can take a long time.

| What | Why now | Where |
|---|---|---|
| **Neon** | Set up for Phase 0. PostgreSQL 18, US region | [neon.com](https://neon.com) |
| **Domain name** | Needed for email (Phase 12), the privacy policy page and the store listings | Any registrar |
| **Terms and privacy policy** | Both stores need them, and a lawyer takes time. The app has empty settings for their web addresses | A lawyer |
| **Support email address** | The app shows it for help. It can come with the domain | Your email provider |
| **Business entity** | Decide whether you launch as a person or a company. Apple, Google, Stripe and Twilio all ask, and changing later is slow | A lawyer or accountant |
| **Apple Developer Program** | Paid yearly. Enrolling as a company needs a D-U-N-S number, which can take a while. Pay only when you are near Phase 13 | [developer.apple.com](https://developer.apple.com/programs/) |

## By phase

| Phase | Account | Cost | What to copy | Notes |
|---|---|---|---|---|
| 0 | GitHub | Free | Nothing | You have one. Create an empty private repository `karpool-backend` |
| 3 | OpenRouteService | Free | `ORS_API_KEY` | **You already have a key** in the app's `.env.local`. Create a second one for the server |
| 0 | Neon | Free plan: 100 compute hours a month, 1 GB for each project | `DATABASE_URL` (pooled), `DATABASE_DIRECT_URL` | Use **PostgreSQL 18** and a **US region** near the Render one |
| 10 | Render | Free plan sleeps after 15 minutes, which drops chat. Use a paid one for real use | Nothing in `.env` | Connects to GitHub |
| 13 | Sentry | Free plan (check) | `SENTRY_DSN` | One project for the backend. Moved from Phase 10 on 2026-12-25: added just before real testing |
| 10 | AWS | Needs a card; small S3 costs | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `S3_BUCKET` | Turn on two-step sign-in and a budget alert. Create a limited user, not root keys |
| 11 | Stripe | Free in test mode, with no business details | `STRIPE_SECRET_KEY` (starts `sk_test_`), `STRIPE_WEBHOOK_SECRET`, `PAYMENT_PROVIDER=stripe`, `STRIPE_TAX` | Business and bank details are needed only for real payments. **Stripe Tax needs the head office address saved in the dashboard** before `STRIPE_TAX=true` works (checked 2026-12-26). The webhook secret comes from a hosted address (Phase 10); until then the return page confirms payments |
| 12 | Resend | Free: 100 emails a day, 3,000 a month | `RESEND_API_KEY` (a sending-only key is enough), `EMAIL_FROM`, `MAIL_PROVIDER=resend`, `MAIL_DAILY_CAP`, `MAIL_PAUSED` | Until your domain is verified it only sends to **your own address**, from `Karpool <onboarding@resend.dev>`. A free hosting subdomain usually cannot be verified: buy a domain before launch |
| 12 | Twilio | About 6¢ per US sign-in ($0.05 + $0.0083 SMS) | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID` | Create a **Verify** service with code length **4**. A trial account only texts numbers you have verified |
| 13 | Google Cloud | Needs a card (check the price of Maps SDK for Android) | An Android map key, for the app only | Only for drawing the map on Android. Restrict it to the app, and set a budget alert |
| 13 | Expo (EAS) | Free plan (check) | `EXPO_ACCESS_TOKEN` | Builds the app |
| 13 | Firebase | Free | Upload its service key to Expo | Android push |
| 13 | Apple Developer Program | Paid yearly (check) | Expo manages the certificates | iPhone push and TestFlight |
| 14 | Google Play Console | One-off fee (check) | Nothing | New personal accounts may need a testing period first (check) |

Keys you make yourself, with no account: `JWT_SECRET` (Phase 1). The prompt for Phase 1 covers it.

## Not needed

- **Stripe Connect:** Karpool does not handle seat fares.
- **Redis:** pg-boss uses PostgreSQL.
- **US carrier registration (A2P 10DLC) for sign-in codes:** Twilio says Verify can be used instead of registering. Emergency texts come from the person's own phone, so they do not need it either.
- **Google Places and Google sign-in:** both were dropped on 2026-12-21.

## Sources

- [Neon plans](https://neon.com/docs/introduction/plans), [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)
- [Render free plan](https://render.com/docs/free)
- [Twilio Verify pricing](https://www.twilio.com/en-us/verify/pricing), [Twilio trial limits](https://www.twilio.com/docs/usage/trials/try-out-verify), [A2P 10DLC and Verify](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc)
- [Resend limits](https://resend.com/docs/knowledge-base/resend-sending-limits), [Resend test domain](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)
- [Google Maps Platform prices](https://developers.google.com/maps/billing-and-pricing/pricing)
- [OpenRouteService plans](https://openrouteservice.org/plans/)
- [Apple review guidelines](https://developer.apple.com/app-store/review/guidelines/), [Apple's 10-K on the Epic case](https://www.sec.gov/Archives/edgar/data/0000320193/000032019326000026/aapl-20260926.htm), [AppleInsider on the proposed rates](https://appleinsider.com/articles/26/08/13/apples-latest-commission-rates-for-external-app-store-purchases-havent-satisfied-epic)
- [Expo push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/), [Expo SDK 58 notifications](https://docs.expo.dev/versions/v58.0.0/sdk/notifications/)
