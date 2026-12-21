import type { ErrorRequestHandler, RequestHandler } from 'express';

/** `message` is shown to people by the app, so write it in plain language. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const notFound: RequestHandler = () => {
  throw new HttpError(404, 'This address does not exist.');
};

const bodyMessages: Record<string, string> = {
  'entity.parse.failed': 'The request could not be read. Please try again.',
  'entity.too.large': 'That is too large to send.',
};

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ status: error.status, message: error.message });
    return;
  }
  // Errors from Express's own parsers carry a 4xx status.
  const status: unknown = error?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    const message = bodyMessages[error.type] ?? 'The request was not valid.';
    res.status(status).json({ status, message });
    return;
  }
  // The full error is not logged: database errors quote the values, which can be personal.
  req.log.error(
    { errorName: error?.name, errorCode: error?.code, stack: stackFrames(error) },
    'Unhandled error',
  );
  res.status(500).json({ status: 500, message: 'Something went wrong. Please try again.' });
};

function stackFrames(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  return error.stack
    ?.split('\n')
    .filter((line) => line.trimStart().startsWith('at '))
    .join('\n');
}
