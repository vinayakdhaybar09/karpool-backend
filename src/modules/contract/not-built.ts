import { Router } from 'express';
import type { ApiDocument } from '../../http/openapi.ts';
import { HttpError } from '../../http/errors.ts';
import { missingOperations, type Contract } from './contract.ts';

/** Stand-ins so the app can run against a half-built server: lists are empty, the rest is 501. */
export function notBuiltRoutes(app: Contract, server: ApiDocument): Router {
  const router = Router({ strict: false });
  // A fixed path such as /rides/recent must win over /rides/{id}.
  const operations = missingOperations(app, server).sort(
    (a, b) => a.path.split('{').length - b.path.split('{').length,
  );
  for (const { method, path, operation } of operations) {
    const success = Object.entries(operation.responses ?? {}).find(([s]) => s.startsWith('2'));
    const isList = success?.[1].content?.['application/json']?.schema?.type === 'array';
    router[method](path.replace(/\{([^}]+)\}/g, ':$1'), (_req, res) => {
      if (!isList) throw new HttpError(501, 'This part is not built yet.');
      res.json([]);
    });
  }
  return router;
}
