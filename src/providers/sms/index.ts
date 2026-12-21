/** Sends a sign-in code and checks it. The real version (Twilio Verify) arrives in Phase 12. */
export interface SmsVerifier {
  send(phone: string): Promise<void>;
  /** False for a wrong, expired, used or blocked code. */
  check(phone: string, code: string): Promise<boolean>;
}
