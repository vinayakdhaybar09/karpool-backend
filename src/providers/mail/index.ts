export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** The real version (Resend) arrives in Phase 12. */
export interface Mailer {
  send(mail: Mail): Promise<void>;
}
