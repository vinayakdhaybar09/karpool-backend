import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import swaggerUi from 'swagger-ui-express';
import type { Config } from './config.ts';
import { errorHandler, notFound } from './http/errors.ts';
import { requestLogger } from './http/logging.ts';
import { buildDocument } from './http/openapi.ts';
import { missingOperations, readAppContract } from './modules/contract/contract.ts';
import { notBuiltRoutes } from './modules/contract/not-built.ts';
import { healthRoutes } from './modules/health/routes.ts';

export interface AppDependencies {
  config: Pick<Config, 'NODE_ENV'>;
  logger: Logger;
  pingDatabase: () => Promise<void>;
}

export function createApp({ config, logger, pingDatabase }: AppDependencies): Express {
  const app = express();
  app.use(requestLogger(logger));
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));

  app.use(healthRoutes(pingDatabase));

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
  app.use(notBuiltRoutes(contract, document));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
