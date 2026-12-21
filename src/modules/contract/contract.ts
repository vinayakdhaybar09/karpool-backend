import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ApiDocument } from '../../http/openapi.ts';

export interface JsonSchema {
  $ref?: string;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  format?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  additionalProperties?: boolean | JsonSchema;
}

export interface Operation {
  parameters?: { name: string; in: string; required?: boolean }[];
  requestBody?: { content?: { 'application/json'?: { schema?: JsonSchema } } };
  responses?: Record<string, { content?: { 'application/json'?: { schema?: JsonSchema } } }>;
}

export interface Contract {
  paths: Record<string, Record<string, Operation>>;
  components?: { schemas?: Record<string, JsonSchema> };
}

const file = fileURLToPath(new URL('../../../contract/app-openapi.json', import.meta.url));

export function readAppContract(): Contract {
  return JSON.parse(readFileSync(file, 'utf8')) as Contract;
}

export interface AppOperation {
  method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  path: string;
  operation: Operation;
}

const methods = ['get', 'post', 'patch', 'put', 'delete'] as const;

export function operationsOf(contract: Contract): AppOperation[] {
  return Object.entries(contract.paths).flatMap(([path, item]) =>
    methods.flatMap((method) => {
      const operation = item[method];
      return operation ? [{ method, path, operation }] : [];
    }),
  );
}

/** Two paths are the same operation whatever their parameters are called. */
export const operationKey = (method: string, path: string) =>
  `${method.toUpperCase()} ${path.replace(/\{[^}]+\}/g, '{}')}`;

export function missingOperations(app: Contract, server: ApiDocument): AppOperation[] {
  const built = new Set(
    Object.entries((server.paths ?? {}) as Contract['paths']).flatMap(([path, item]) =>
      Object.keys(item).map((method) => operationKey(method, path)),
    ),
  );
  return operationsOf(app).filter(({ method, path }) => !built.has(operationKey(method, path)));
}
