import { HttpError } from '../../http/errors.ts';
import type { RateLimiter } from '../../http/rate-limit.ts';
import type { Mailer } from '../../providers/mail/index.ts';
import { newCode } from '../../providers/sms/local.ts';
import { CODE_MINUTES, type CodeStore } from '../auth/codes.ts';
import type { UserService } from '../users/service.ts';
import { companyNameFrom, domainOf } from './domains.ts';
import type { createCompanyRepository } from './repository.ts';

const RESEND_SECONDS = 30;
const HOUR = 3_600_000;

export const emailLimits = {
  send: { max: 5, windowMs: HOUR },
  check: { max: 15, windowMs: HOUR },
};

export interface WorkEmailDependencies {
  repository: ReturnType<typeof createCompanyRepository>;
  users: UserService;
  codes: CodeStore;
  mailer: Mailer;
  limiter: RateLimiter;
  now: () => Date;
  fixedCode?: string;
  /** Posts the person's daily rides: a motorcycle needs a verified work email. */
  onVerified?: (userId: string) => Promise<void>;
}

/** A code is tied to the person and the address, so nobody else's request can replace it. */
const target = (userId: string, email: string) => `${userId}:${email}`;

export function createWorkEmailService(deps: WorkEmailDependencies) {
  const { repository, users, codes, mailer, limiter, now } = deps;

  return {
    search: (query: string) => repository.search(query),
    hasWorkEmail: (userId: string) => repository.hasWorkEmail(userId),

    async sendCode(userId: string, email: string) {
      if (await limiter.first(`email:soon:${userId}:${email}`, RESEND_SECONDS * 1000)) {
        await limiter.take(`email:user:${userId}`, emailLimits.send);
        await limiter.take(`email:to:${email}`, emailLimits.send);
        const code = newCode(deps.fixedCode);
        await codes.save('work_email', target(userId, email), code);
        await mailer.send({
          to: email,
          subject: 'Your Karpool code',
          text: `${code} is your code to verify this work email. It lasts ${CODE_MINUTES} minutes.`,
        });
      }
      return { resendInSeconds: RESEND_SECONDS };
    },

    async verify(userId: string, email: string, code: string) {
      await limiter.take(`email:check:${userId}`, emailLimits.check);
      if (!(await codes.use('work_email', target(userId, email), code))) {
        throw new HttpError(400, 'That code is wrong or has expired. Ask for a new one.');
      }
      // Checked after the code, so that only the address's owner learns it is in use.
      if (await repository.emailTakenByAnother(email, userId)) {
        throw new HttpError(409, 'This work email is already used on another account.');
      }
      const domain = domainOf(email);
      let company = await repository.findByDomain(domain);
      if (!company) {
        await repository.createForDomain(domain, companyNameFrom(domain));
        company = await repository.findByDomain(domain);
      }
      if (!company) throw new Error('The company was not saved.');
      await repository.saveWorkEmail(userId, email, company.id, now());
      await users.setCompany(userId, { companyId: company.id, companyName: company.name });
      await deps.onVerified?.(userId);
      return { verified: true, companyName: company.name };
    },
  };
}

export type WorkEmailService = ReturnType<typeof createWorkEmailService>;
