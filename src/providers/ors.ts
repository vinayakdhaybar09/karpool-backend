import { HttpError } from '../http/errors.ts';

export interface OrsOptions {
  apiKey: string;
  baseUrl: string;
  fetch?: typeof fetch;
}

export class OrsError extends HttpError {
  /** What OpenRouteService answered; 0 when it could not be reached. */
  readonly upstream: number;
  /** The service took too long, which is not the same as refusing. */
  readonly timedOut: boolean;

  constructor(upstream: number, status: number, message: string, timedOut = false) {
    super(status, message);
    this.upstream = upstream;
    this.timedOut = timedOut;
  }
}

const unreachable = (upstream: number) =>
  new OrsError(upstream, 503, 'The map service is not answering. Try again shortly.');

/** One call, with failures turned into messages a person can act on. The key is never logged. */
export function createOrsClient({ apiKey, baseUrl, fetch: send = fetch }: OrsOptions) {
  return async function call<T>(
    path: string,
    init: RequestInit = {},
    timeoutMs = 10_000,
  ): Promise<T> {
    let response: Response;
    try {
      response = await send(`${baseUrl.replace(/\/$/, '')}${path}`, {
        ...init,
        headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if ((error as Error).name === 'TimeoutError') {
        throw new OrsError(0, 503, unreachable(0).message, true);
      }
      throw unreachable(0);
    }
    if (response.status === 429) {
      throw new OrsError(429, 429, 'Too many map searches. Try again in a minute.');
    }
    if (response.status === 400 || response.status === 404) {
      throw new OrsError(response.status, 400, 'No road was found there. Try another place.');
    }
    if (!response.ok) throw unreachable(response.status);
    try {
      return (await response.json()) as T;
    } catch {
      throw unreachable(response.status);
    }
  };
}
