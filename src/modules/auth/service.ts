import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../../http/errors.ts';
import type { RateLimiter } from '../../http/rate-limit.ts';
import type { SmsVerifier } from '../../providers/sms/index.ts';
import type { UserService } from '../users/service.ts';
import type { SessionRepository } from './repository.ts';
import type { Tokens } from './tokens.ts';

export const RESEND_SECONDS = 30;
const SESSION_DAYS = 60;
const REPLAY_SECONDS = 30;
const HOUR = 3_600_000;

export const limits = {
  sendPerPhone: { max: 5, windowMs: HOUR },
  sendPerIp: { max: 20, windowMs: HOUR },
  checkPerPhone: { max: 15, windowMs: HOUR },
  checkPerIp: { max: 60, windowMs: HOUR },
};

export interface AuthDependencies {
  sessions: SessionRepository;
  users: UserService;
  sms: SmsVerifier;
  tokens: Tokens;
  limiter: RateLimiter;
  now: () => Date;
  /** A session ended, by signing out or a reused refresh token. Open sockets of it close. */
  sessionEnded?: (sessionId: string) => void;
}

const sessionOver = () => new HttpError(401, 'Please sign in again.');

export function createAuthService(deps: AuthDependencies) {
  const { sessions, users, sms, tokens, limiter, now } = deps;
  const after = (ms: number) => new Date(now().getTime() + ms);
  const expiry = () => after(SESSION_DAYS * 24 * HOUR);

  return {
    async sendCode(phone: string, ip: string) {
      await limiter.take(`send:ip:${ip}`, limits.sendPerIp);
      // Pressing "Send" again too soon sends nothing and keeps the code already sent.
      if (await limiter.first(`send:soon:${phone}`, RESEND_SECONDS * 1000)) {
        await limiter.take(`send:phone:${phone}`, limits.sendPerPhone);
        await sms.send(phone);
      }
      return { resendInSeconds: RESEND_SECONDS };
    },

    async signIn(phone: string, code: string, ip: string) {
      await limiter.take(`check:ip:${ip}`, limits.checkPerIp);
      await limiter.take(`check:phone:${phone}`, limits.checkPerPhone);
      // 400, not 401: the app treats 401 as "the session is over".
      if (!(await sms.check(phone, code))) {
        throw new HttpError(400, 'That code is wrong or has expired. Ask for a new one.');
      }
      const user = await users.signInByPhone(phone);
      const sessionId = randomUUID();
      const refreshToken = tokens.firstRefresh(sessionId);
      await sessions.create({
        id: sessionId,
        userId: user.id,
        refreshHash: tokens.hash(refreshToken),
        expiresAt: expiry(),
      });
      return { token: await tokens.signAccess({ userId: user.id, sessionId }), refreshToken };
    },

    async refresh(refreshToken: string) {
      const sessionId = refreshToken.split('.')[0] ?? '';
      if (!z.uuid().safeParse(sessionId).success) throw sessionOver();
      const hash = tokens.hash(refreshToken);
      const next = tokens.nextRefresh(refreshToken);

      let reused = false;
      // Returns nothing instead of throwing, so that a revocation is not rolled back.
      const userId = await sessions.locked(sessionId, async (session, update) => {
        if (!session || session.revokedAt || session.expiresAt <= now()) return undefined;
        if (hash === session.refreshHash) {
          await update({
            refreshHash: tokens.hash(next),
            previousHash: hash,
            replacedAt: now(),
            expiresAt: expiry(),
          });
          return session.userId;
        }
        const repeated =
          hash === session.previousHash &&
          session.replacedAt !== null &&
          now().getTime() - session.replacedAt.getTime() <= REPLAY_SECONDS * 1000 &&
          tokens.hash(next) === session.refreshHash;
        if (repeated) return session.userId;
        // An old token was used again: someone else may hold a copy.
        await update({ revokedAt: now() });
        reused = true;
        return undefined;
      });

      if (reused) deps.sessionEnded?.(sessionId);
      if (!userId || !(await users.active(userId))) throw sessionOver();
      return { token: await tokens.signAccess({ userId, sessionId }), refreshToken: next };
    },

    async signOut(sessionId: string) {
      await sessions.revoke(sessionId, now());
      deps.sessionEnded?.(sessionId);
    },

    /** The session and user behind an access token, or 401. */
    async authenticate(accessToken: string) {
      const claims = await tokens.readAccess(accessToken);
      if (!claims) throw sessionOver();
      const session = await sessions.find(claims.sessionId);
      if (!session || session.revokedAt || session.expiresAt <= now()) throw sessionOver();
      const user = await users.active(claims.userId);
      if (!user) throw sessionOver();
      return { sessionId: session.id, user, expiresAt: claims.expiresAt };
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
