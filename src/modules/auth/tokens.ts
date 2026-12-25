import { createHash, createHmac, randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';

export interface AccessClaims {
  userId: string;
  sessionId: string;
}

export interface AccessRead extends AccessClaims {
  expiresAt: Date;
}

export function createTokens(secret: string, accessMinutes: number, now: () => Date) {
  const key = new TextEncoder().encode(secret);
  const seconds = () => Math.floor(now().getTime() / 1000);
  return {
    signAccess({ userId, sessionId }: AccessClaims): Promise<string> {
      return new SignJWT({ sid: sessionId })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(userId)
        .setIssuedAt(seconds())
        .setExpirationTime(seconds() + accessMinutes * 60)
        .sign(key);
    },

    async readAccess(token: string): Promise<AccessRead | undefined> {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ['HS256'],
          currentDate: now(),
          requiredClaims: ['sub', 'sid', 'exp'],
        });
        return {
          userId: payload.sub as string,
          sessionId: payload.sid as string,
          expiresAt: new Date((payload.exp as number) * 1000),
        };
      } catch {
        return undefined;
      }
    },

    /** A refresh token names its session, so that any old one can be recognised. */
    firstRefresh(sessionId: string): string {
      return `${sessionId}.${randomBytes(32).toString('base64url')}`;
    },

    /**
     * The next token follows from the last. A repeated refresh, after a lost reply or two at
     * once, therefore gets the same answer instead of replacing the other one's token.
     */
    nextRefresh(token: string): string {
      const sessionId = token.slice(0, token.indexOf('.'));
      const next = createHmac('sha256', secret).update(`refresh:${token}`).digest('base64url');
      return `${sessionId}.${next}`;
    },

    hash: (token: string) => createHash('sha256').update(token).digest('hex'),
  };
}

export type Tokens = ReturnType<typeof createTokens>;
