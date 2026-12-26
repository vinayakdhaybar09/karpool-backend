export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** Resend sends for real; the local version only prints in the log. */
export interface Mailer {
  send(mail: Mail): Promise<void>;
}
