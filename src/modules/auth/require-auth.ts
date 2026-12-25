import type { RequestHandler, Response } from 'express';
import { HttpError } from '../../http/errors.ts';
import type { UserRow } from '../users/repository.ts';
import type { AuthService } from './service.ts';

export interface SignedIn {
  sessionId: string;
  user: UserRow;
  /** When the access token used for this call stops working. */
  expiresAt: Date;
}

export function createRequireAuth(auth: AuthService): RequestHandler {
  return async (req, res, next) => {
    const [scheme, token] = req.headers.authorization?.split(' ') ?? [];
    if (scheme !== 'Bearer' || !token) throw new HttpError(401, 'Please sign in again.');
    res.locals.signedIn = await auth.authenticate(token);
    next();
  };
}

export function signedInUser(res: Response): SignedIn {
  return res.locals.signedIn as SignedIn;
}
