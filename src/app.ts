import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import swaggerUi from 'swagger-ui-express';
import type { Config } from './config.ts';
import type { Orm } from './db/client.ts';
import { errorHandler, notFound } from './http/errors.ts';
import { requestLogger } from './http/logging.ts';
import { buildDocument } from './http/openapi.ts';
import { createRateLimiter } from './http/rate-limit.ts';
import { appConfigRoutes } from './modules/app/routes.ts';
import { createCodeStore } from './modules/auth/codes.ts';
import { createSessionRepository } from './modules/auth/repository.ts';
import { createRequireAuth } from './modules/auth/require-auth.ts';
import { authRoutes } from './modules/auth/routes.ts';
import { createAuthService } from './modules/auth/service.ts';
import { createTokens } from './modules/auth/tokens.ts';
import { commuteRoutes } from './modules/commutes/routes.ts';
import { createCommuteService } from './modules/commutes/service.ts';
import { placeRoutes } from './modules/places/routes.ts';
import { createPlacesService } from './modules/places/service.ts';
import { primeRoutes } from './modules/prime/routes.ts';
import { paymentRoutes, paymentWebhookRoutes } from './modules/payments/routes.ts';
import { createPaymentService, type PaymentService } from './modules/payments/service.ts';
import { referralRoutes } from './modules/referrals/routes.ts';
import { createReferralService } from './modules/referrals/service.ts';
import type { FileStore } from './providers/files/index.ts';
import { createLocalFiles, localFileRoutes } from './providers/files/local.ts';
import { uploadRoutes } from './modules/uploads/routes.ts';
import { createUploadService, type UploadService } from './modules/uploads/service.ts';
import type { PaymentProvider } from './providers/payments/index.ts';
import { createLocalPayments, localPaymentRoutes } from './providers/payments/local.ts';
import { createStripeFromConfig } from './providers/payments/stripe.ts';
import { createPrimeService } from './modules/prime/service.ts';
import { rideRoutes } from './modules/rides/routes.ts';
import { createRideService } from './modules/rides/service.ts';
import { matchingRoutes } from './modules/matching/routes.ts';
import { createMatchingService } from './modules/matching/service.ts';
import { peopleRoutes } from './modules/people/routes.ts';
import { createPeopleService } from './modules/people/service.ts';
import { safetyRoutes } from './modules/safety/routes.ts';
import { createSafetyService } from './modules/safety/service.ts';
import { notificationRoutes } from './modules/notifications/routes.ts';
import { createNotificationService } from './modules/notifications/service.ts';
import { requestRoutes } from './modules/requests/routes.ts';
import { createRequestService, type RequestService } from './modules/requests/service.ts';
import type { PushSender } from './providers/push/index.ts';
import { createLocalPush } from './providers/push/local.ts';
import { createJobs, type Jobs } from './jobs/index.ts';
import { createHub } from './modules/chat/hub.ts';
import { chatRoutes } from './modules/chat/routes.ts';
import { createChatService } from './modules/chat/service.ts';
import type { Who } from './modules/chat/socket.ts';
import type { Hub } from './modules/chat/hub.ts';
import { createMatchAlerts } from './modules/matching/alerts.ts';
import { ratingRoutes } from './modules/ratings/routes.ts';
import { createRatingService } from './modules/ratings/service.ts';
import { createDailyRides, type DailyRides } from './modules/rides/daily.ts';
import { tripRoutes } from './modules/requests/trip-routes.ts';
import { createTripService } from './modules/requests/trips.ts';
import { createCompanyRepository } from './modules/companies/repository.ts';
import { companyRoutes } from './modules/companies/routes.ts';
import { createWorkEmailService } from './modules/companies/service.ts';
import { missingOperations, readAppContract } from './modules/contract/contract.ts';
import { notBuiltRoutes } from './modules/contract/not-built.ts';
import { healthRoutes } from './modules/health/routes.ts';
import { userRoutes } from './modules/users/routes.ts';
import { createUserService } from './modules/users/service.ts';
import type { Mailer } from './providers/mail/index.ts';
import { createGuardedMailer } from './providers/mail/guarded.ts';
import { createLocalMailer } from './providers/mail/local.ts';
import { createResendMailer } from './providers/mail/resend.ts';
import type { PlacesProvider } from './providers/places/index.ts';
import { createLocalPlaces } from './providers/places/local.ts';
import { createOrsPlaces } from './providers/places/ors.ts';
import type { RoutingProvider } from './providers/routing/index.ts';
import { createLocalRouting } from './providers/routing/local.ts';
import { createOrsRouting } from './providers/routing/ors.ts';
import type { SmsVerifier } from './providers/sms/index.ts';
import { createLocalSmsVerifier } from './providers/sms/local.ts';

export interface AppDependencies {
  config: Pick<
    Config,
    | 'NODE_ENV'
    | 'JWT_SECRET'
    | 'ACCESS_TOKEN_MINUTES'
    | 'DEV_OTP_CODE'
    | 'MIN_APP_VERSION'
    | 'ORS_API_KEY'
    | 'ORS_BASE_URL'
    | 'STORAGE_DIR'
    | 'PAYMENT_PROVIDER'
    | 'MAIL_PROVIDER'
    | 'RESEND_API_KEY'
    | 'EMAIL_FROM'
    | 'MAIL_DAILY_CAP'
    | 'MAIL_PAUSED'
    | 'STRIPE_SECRET_KEY'
    | 'STRIPE_WEBHOOK_SECRET'
    | 'STRIPE_TAX'
  >;
  logger: Logger;
  db: Orm;
  pingDatabase: () => Promise<void>;
  now?: () => Date;
  sms?: SmsVerifier;
  mailer?: Mailer;
  routing?: RoutingProvider;
  places?: PlacesProvider;
  push?: PushSender;
  payments?: PaymentProvider;
  files?: FileStore;
}

/** The app, the background jobs and the socket's parts, built from the same services. */
export type KarpoolApp = Express & {
  locals: {
    jobs: Jobs;
    /** What the WebSocket at /ws needs (see src/server.ts). */
    realtime: { hub: Hub; authenticate: (accessToken: string) => Promise<Who> };
  };
};

export function createApp(dependencies: AppDependencies): KarpoolApp {
  const { config, logger, db, pingDatabase, now = () => new Date() } = dependencies;
  // Requests need rides, and rides and accounts must tell requests when they change.
  // These stand in until the request service exists, a few lines below.
  const late: {
    requests?: RequestService;
    daily?: DailyRides;
    payments?: PaymentService;
    uploads?: UploadService;
  } = {};
  const hub = createHub();
  // Daily rides are posted right after a change. If the map service is down they wait for the hourly job.
  const postDaily = async (userId: string) => {
    try {
      await late.daily?.sync(userId);
    } catch (error) {
      logger.warn({ errorName: (error as Error).name }, 'Daily rides were not posted');
    }
  };
  const requestsNow = () => {
    if (!late.requests) throw new Error('Requests are not ready yet.');
    return late.requests;
  };
  const uploadsNow = () => {
    if (!late.uploads) throw new Error('Uploads are not ready yet.');
    return late.uploads;
  };
  const users = createUserService(
    db,
    now,
    config.JWT_SECRET,
    {
      closeTravel: (tx, userId) => requestsNow().closeTravel(tx, userId),
      vehicleInUse: (tx, userId, type) => requestsNow().vehicleInUse(tx, userId, type),
      changed: postDaily,
    },
    {
      claim: (tx, userId, url, current, kind) => uploadsNow().claim(tx, userId, url, current, kind),
      release: (tx, userId, keys) => uploadsNow().release(tx, userId, keys),
      removeAll: (tx, userId) => uploadsNow().removeAll(tx, userId),
    },
  );
  const app = express();
  app.use(requestLogger(logger));
  // Photos arrive as raw bytes, so this comes before the JSON reader. The local store stands in for S3 and refuses production.
  const limiter = createRateLimiter(db, now);
  const localFiles = dependencies.files ? undefined : createLocalFiles(config, now);
  late.uploads = createUploadService({
    db,
    files: dependencies.files ?? localFiles!,
    limiter,
    now,
  });
  if (localFiles)
    app.use(localFileRoutes(localFiles, (key, bytes) => uploadsNow().receive(key, bytes)));
  // Stripe signs the exact bytes it sends, so its webhook also comes before the JSON reader.
  // The local provider refuses production; a live Stripe key is refused outside it (config).
  const paymentProvider =
    dependencies.payments ??
    (config.PAYMENT_PROVIDER === 'stripe'
      ? createStripeFromConfig(config, now)
      : createLocalPayments(config));
  app.use(
    paymentWebhookRoutes(paymentProvider, () => {
      if (!late.payments) throw new Error('Payments are not ready yet.');
      return late.payments;
    }),
  );
  // Helmet tells browsers to switch every request on a page to https. The dev server has no
  // https, so the test payment page's buttons would do nothing on a phone. Kept in production.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          'upgrade-insecure-requests': config.NODE_ENV === 'production' ? [] : null,
        },
      },
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.use(healthRoutes(pingDatabase));
  app.use(appConfigRoutes(config.MIN_APP_VERSION));

  // Built after the route modules are imported, so that each has registered itself.
  const document = buildDocument();
  app.get('/openapi.json', (_req, res) => {
    res.json(document);
  });
  if (config.NODE_ENV === 'development') {
    app.use('/docs', swaggerUi.serve, swaggerUi.setup(document));
  }

  const contract = readAppContract();
  const missing = missingOperations(contract, document);
  if (config.NODE_ENV === 'production' && missing.length) {
    throw new Error(
      `${missing.length} app operations are not built yet: not ready for production.`,
    );
  }

  // Made after the production check above: the local providers refuse to exist there.
  const auth = createAuthService({
    sessions: createSessionRepository(db),
    users,
    sms: dependencies.sms ?? createLocalSmsVerifier({ db, logger, now, config }),
    tokens: createTokens(config.JWT_SECRET, config.ACCESS_TOKEN_MINUTES, now),
    limiter,
    now,
    sessionEnded: (sessionId) => hub.closeSession(sessionId),
  });
  const requireAuth = createRequireAuth(auth);
  app.locals.realtime = {
    hub,
    authenticate: async (token: string): Promise<Who> => {
      const { sessionId, user, expiresAt } = await auth.authenticate(token);
      return { userId: user.id, sessionId, expiresAt };
    },
  };
  app.use(authRoutes(auth, requireAuth));
  app.use(userRoutes(users, requireAuth));
  app.use(uploadRoutes(uploadsNow(), requireAuth));
  const commutes = createCommuteService(db, postDaily);
  app.use(commuteRoutes(commutes, requireAuth));

  const ors = config.ORS_API_KEY && {
    apiKey: config.ORS_API_KEY,
    baseUrl: config.ORS_BASE_URL ?? 'https://api.heigit.org',
  };
  if (!ors && config.NODE_ENV === 'production') {
    throw new Error('ORS_API_KEY is needed in production.');
  }
  const routing = dependencies.routing ?? (ors ? createOrsRouting(ors) : createLocalRouting());
  const places = createPlacesService({
    db,
    routing,
    places: dependencies.places ?? (ors ? createOrsPlaces(ors) : createLocalPlaces()),
    commutes,
    limiter,
    now,
  });
  const prime = createPrimeService(db, now, postDaily);
  app.use(placeRoutes(places, requireAuth));
  app.use(primeRoutes(prime, requireAuth));
  const workEmail = createWorkEmailService({
    repository: createCompanyRepository(db),
    users,
    codes: createCodeStore(db, config.JWT_SECRET, now),
    mailer:
      dependencies.mailer ??
      (config.MAIL_PROVIDER === 'resend'
        ? createGuardedMailer({
            mailer: createResendMailer({
              apiKey: config.RESEND_API_KEY!,
              from: config.EMAIL_FROM!,
            }),
            take: limiter.take,
            dailyCap: config.MAIL_DAILY_CAP,
            paused: config.MAIL_PAUSED,
            logger,
          })
        : createLocalMailer(logger, config)),
    limiter,
    now,
    fixedCode: config.DEV_OTP_CODE,
    onVerified: postDaily,
  });
  const rideService = createRideService({
    db,
    places,
    prime,
    users,
    workEmail,
    hooks: {
      affected: (rideId) => requestsNow().hooks.affected(rideId),
      cancelRide: (ride) => requestsNow().hooks.cancelRide(ride),
      edited: (tx, before, after) => requestsNow().hooks.edited(tx, before, after),
    },
    now,
  });
  const matching = createMatchingService({ db, rides: rideService, workEmail, now });
  const notifications = createNotificationService(
    db,
    dependencies.push ?? createLocalPush(logger, config),
    hub,
  );
  late.requests = createRequestService({
    db,
    prime,
    users,
    workEmail,
    rides: rideService,
    matching,
    notifications,
    now,
  });
  const trips = createTripService({ db, rides: rideService, notifications, now });
  late.daily = createDailyRides({
    db,
    routing,
    prime,
    users,
    workEmail,
    hooks: { affected: (rideId) => requestsNow().hooks.affected(rideId) },
    now,
  });
  app.locals.jobs = createJobs({
    db,
    daily: late.daily,
    trips,
    alerts: createMatchAlerts({ db, notifications, now }),
    uploads: uploadsNow(),
    now,
  });
  const referrals = createReferralService({
    db,
    prime,
    limiter,
    hasPurchased: (userId) => {
      if (!late.payments) throw new Error('Payments are not ready yet.');
      return late.payments.hasPurchased(userId);
    },
  });
  late.payments = createPaymentService({
    db,
    prime,
    referrals,
    provider: paymentProvider,
    now,
    logger,
  });
  app.use(paymentRoutes(late.payments, requireAuth));
  app.use(referralRoutes(referrals, requireAuth));
  if (paymentProvider.name === 'local') app.use(localPaymentRoutes(late.payments));
  app.use(rideRoutes(rideService, requireAuth));
  app.use(tripRoutes(trips, requireAuth));
  app.use(ratingRoutes(createRatingService(db, now), requireAuth));
  app.use(matchingRoutes(matching, requireAuth));
  app.use(requestRoutes(late.requests, requireAuth));
  app.use(notificationRoutes(notifications, requireAuth, now));
  app.use(chatRoutes(createChatService({ db, realtime: hub, limiter, now }), requireAuth));
  app.use(safetyRoutes(createSafetyService(db, late.requests), requireAuth));
  app.use(peopleRoutes(createPeopleService(db), requireAuth));
  app.use(companyRoutes(workEmail, requireAuth));

  app.use(notBuiltRoutes(contract, document));

  app.use(notFound);
  app.use(errorHandler);
  return app as KarpoolApp;
}
