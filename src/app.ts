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
import { createCompanyRepository } from './modules/companies/repository.ts';
import { companyRoutes } from './modules/companies/routes.ts';
import { createWorkEmailService } from './modules/companies/service.ts';
import { missingOperations, readAppContract } from './modules/contract/contract.ts';
import { notBuiltRoutes } from './modules/contract/not-built.ts';
import { healthRoutes } from './modules/health/routes.ts';
import { userRoutes } from './modules/users/routes.ts';
import { createUserService } from './modules/users/service.ts';
import type { Mailer } from './providers/mail/index.ts';
import { createLocalMailer } from './providers/mail/local.ts';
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
}

export function createApp(dependencies: AppDependencies): Express {
  const { config, logger, db, pingDatabase, now = () => new Date() } = dependencies;
  // Requests need rides, and rides and accounts must tell requests when they change.
  // These stand in until the request service exists, a few lines below.
  const late: { requests?: RequestService } = {};
  const requestsNow = () => {
    if (!late.requests) throw new Error('Requests are not ready yet.');
    return late.requests;
  };
  const users = createUserService(db, now, config.JWT_SECRET, {
    closeTravel: (tx, userId) => requestsNow().closeTravel(tx, userId),
    vehicleInUse: (tx, userId, type) => requestsNow().vehicleInUse(tx, userId, type),
  });
  const app = express();
  app.use(requestLogger(logger));
  app.use(helmet());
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
  const limiter = createRateLimiter(db, now);
  const auth = createAuthService({
    sessions: createSessionRepository(db),
    users,
    sms: dependencies.sms ?? createLocalSmsVerifier({ db, logger, now, config }),
    tokens: createTokens(config.JWT_SECRET, config.ACCESS_TOKEN_MINUTES, now),
    limiter,
    now,
  });
  const requireAuth = createRequireAuth(auth);
  app.use(authRoutes(auth, requireAuth));
  app.use(userRoutes(users, requireAuth));
  const commutes = createCommuteService(db);
  app.use(commuteRoutes(commutes, requireAuth));

  const ors = config.ORS_API_KEY && {
    apiKey: config.ORS_API_KEY,
    baseUrl: config.ORS_BASE_URL ?? 'https://api.heigit.org',
  };
  if (!ors && config.NODE_ENV === 'production') {
    throw new Error('ORS_API_KEY is needed in production.');
  }
  const places = createPlacesService({
    db,
    routing: dependencies.routing ?? (ors ? createOrsRouting(ors) : createLocalRouting()),
    places: dependencies.places ?? (ors ? createOrsPlaces(ors) : createLocalPlaces()),
    commutes,
    limiter,
    now,
  });
  const prime = createPrimeService(db, now);
  app.use(placeRoutes(places, requireAuth));
  app.use(primeRoutes(prime, requireAuth));
  const workEmail = createWorkEmailService({
    repository: createCompanyRepository(db),
    users,
    codes: createCodeStore(db, config.JWT_SECRET, now),
    mailer: dependencies.mailer ?? createLocalMailer(logger, config),
    limiter,
    now,
    fixedCode: config.DEV_OTP_CODE,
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
  app.use(rideRoutes(rideService, requireAuth));
  app.use(matchingRoutes(matching, requireAuth));
  app.use(requestRoutes(late.requests, requireAuth));
  app.use(notificationRoutes(notifications, requireAuth, now));
  app.use(safetyRoutes(createSafetyService(db, late.requests), requireAuth));
  app.use(peopleRoutes(createPeopleService(db), requireAuth));
  app.use(companyRoutes(workEmail, requireAuth));

  app.use(notBuiltRoutes(contract, document));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
