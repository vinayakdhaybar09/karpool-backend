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
import type { SmsVerifier } from './providers/sms/index.ts';
import { createLocalSmsVerifier } from './providers/sms/local.ts';

export interface AppDependencies {
  config: Pick<
    Config,
    'NODE_ENV' | 'JWT_SECRET' | 'ACCESS_TOKEN_MINUTES' | 'DEV_OTP_CODE' | 'MIN_APP_VERSION'
  >;
  logger: Logger;
  db: Orm;
  pingDatabase: () => Promise<void>;
  now?: () => Date;
  sms?: SmsVerifier;
  mailer?: Mailer;
}

export function createApp(dependencies: AppDependencies): Express {
  const { config, logger, db, pingDatabase, now = () => new Date() } = dependencies;
  const users = createUserService(db, now, config.JWT_SECRET);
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
  app.use(commuteRoutes(createCommuteService(db), requireAuth));
  const workEmail = createWorkEmailService({
    repository: createCompanyRepository(db),
    users,
    codes: createCodeStore(db, config.JWT_SECRET, now),
    mailer: dependencies.mailer ?? createLocalMailer(logger, config),
    limiter,
    now,
    fixedCode: config.DEV_OTP_CODE,
  });
  app.use(companyRoutes(workEmail, requireAuth));

  app.use(notBuiltRoutes(contract, document));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
