import type { ApiDocument } from '../../http/openapi.ts';
import { operationKey, operationsOf, type Contract, type JsonSchema, type Operation } from './contract.ts';

type Direction = 'request' | 'response';

/**
 * Lists where a built operation no longer fits the app. The server may add optional request
 * fields and extra response fields; it may not drop, retype or newly require anything.
 */
export function contractDifferences(app: Contract, server: ApiDocument) {
  const serverDoc = server as unknown as Contract;
  const built = new Map(
    operationsOf(serverDoc).map((o) => [operationKey(o.method, o.path), o.operation]),
  );
  const found = operationsOf(app).flatMap(({ method, path, operation }) => {
    const mine = built.get(operationKey(method, path));
    if (!mine) return [];
    const name = `${method.toUpperCase()} ${path}`;
    return [
      ...compare(body(operation), body(mine), 'request', app, serverDoc, `${name} request`),
      ...compare(reply(operation), reply(mine), 'response', app, serverDoc, `${name} response`),
      ...parameterDifferences(operation, mine, name),
    ];
  });
  // An optional reply field may arrive in a later phase. It is listed, but breaks nothing.
  return {
    breaking: found.filter((line) => !line.endsWith(NOT_SENT)),
    notSent: found.filter((line) => line.endsWith(NOT_SENT)),
  };
}

const NOT_SENT = ': is not sent yet';

const body = (o: Operation) => o.requestBody?.content?.['application/json']?.schema;

const reply = (o: Operation) =>
  Object.entries(o.responses ?? {}).find(([status]) => status.startsWith('2'))?.[1].content?.[
    'application/json'
  ]?.schema;

function parameterDifferences(app: Operation, server: Operation, name: string): string[] {
  const query = (o: Operation) => (o.parameters ?? []).filter((p) => p.in === 'query');
  const theirs = query(app);
  const mine = query(server);
  return [
    ...theirs
      .filter((p) => !mine.some((m) => m.name === p.name))
      .map((p) => `${name}: query "${p.name}" is not accepted`),
    ...mine
      .filter((m) => m.required && !theirs.some((p) => p.name === m.name && p.required))
      .map((m) => `${name}: query "${m.name}" is required, but the app may not send it`),
  ];
}

function resolve(schema: JsonSchema, doc: Contract): JsonSchema {
  if (!schema.$ref) return schema;
  const target = doc.components?.schemas?.[schema.$ref.split('/').pop() as string];
  if (!target) throw new Error(`Unknown reference ${schema.$ref}`);
  return resolve(target, doc);
}

/** `{type: [string, null]}`, `anyOf` and `oneOf` all become a list of single-type choices. */
function choices(schema: JsonSchema, doc: Contract): JsonSchema[] {
  const s = resolve(schema, doc);
  const union = s.anyOf ?? s.oneOf;
  if (union) return union.flatMap((part) => choices(part, doc));
  // A null choice has no fields of its own, whatever the object beside it requires.
  if (Array.isArray(s.type)) {
    return s.type.map((type) => (type === 'null' ? { type } : { ...s, type }));
  }
  return [s];
}

const kind = (s: JsonSchema) => {
  const type = s.type ?? (s.const !== undefined ? typeof s.const : undefined);
  return type === 'integer' ? 'number' : ((type as string | undefined) ?? 'any');
};

const values = (s: JsonSchema): unknown[] | undefined =>
  s.const !== undefined ? [s.const] : s.enum;

function compare(
  app: JsonSchema | undefined,
  server: JsonSchema | undefined,
  direction: Direction,
  appDoc: Contract,
  serverDoc: Contract,
  at: string,
): string[] {
  if (!app) {
    return server && direction === 'request' && resolve(server, serverDoc).required?.length
      ? [`${at}: the server requires a body the app does not send`]
      : [];
  }
  if (!server) return [`${at}: is missing`];

  const theirs = choices(app, appDoc);
  const mine = choices(server, serverDoc);
  // Whatever is sent must be understood: by the server for a request, by the app for a response.
  const [sent, accepted] = direction === 'request' ? [theirs, mine] : [mine, theirs];

  return sent.flatMap((from) => {
    const sameKind = accepted.filter((to) => kind(to) === kind(from) || kind(to) === 'any');
    if (kind(from) === 'any' && accepted.some((to) => kind(to) !== 'any')) {
      return [`${at}: the type is not fixed`];
    }
    if (!sameKind.length) return [`${at}: ${kind(from)} is not accepted`];
    // A union of objects: one matching choice is enough.
    const results = sameKind.map((to) => {
      const appSide = direction === 'request' ? from : to;
      const serverSide = direction === 'request' ? to : from;
      return compareOne(appSide, serverSide, direction, appDoc, serverDoc, at);
    });
    return results.reduce((best, next) => (next.length < best.length ? next : best));
  });
}

function compareOne(
  app: JsonSchema,
  server: JsonSchema,
  direction: Direction,
  appDoc: Contract,
  serverDoc: Contract,
  at: string,
): string[] {
  const out: string[] = [];
  const [sent, accepted] = direction === 'request' ? [app, server] : [server, app];
  const allowed = values(accepted);
  if (allowed) {
    const given = values(sent);
    if (!given || given.some((v) => !allowed.includes(v))) out.push(`${at}: allows other values`);
  }
  if (app.items) {
    out.push(...compare(app.items, server.items, direction, appDoc, serverDoc, `${at}[]`));
  }
  const appFields = app.properties ?? {};
  const serverFields = server.properties ?? {};
  for (const [field, schema] of Object.entries(appFields)) {
    const mine = serverFields[field];
    if (!mine) {
      const optional = direction === 'response' && !app.required?.includes(field);
      out.push(`${at}.${field}${optional ? NOT_SENT : ': is missing'}`);
      continue;
    }
    out.push(...compare(schema, mine, direction, appDoc, serverDoc, `${at}.${field}`));
    const appNeeds = app.required?.includes(field);
    const serverNeeds = server.required?.includes(field);
    if (direction === 'response' && appNeeds && !serverNeeds) {
      out.push(`${at}.${field}: may be left out, but the app needs it`);
    }
  }
  if (direction === 'request') {
    for (const field of server.required ?? []) {
      if (!app.required?.includes(field)) {
        out.push(`${at}.${field}: is required, but the app may not send it`);
      }
    }
  }
  return out;
}
