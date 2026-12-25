/**
 * Keeps photo files. Only the uploads module knows this interface.
 * It is shaped like S3 with presigned addresses, so Phase 10 can swap in the real one:
 * a phone sends a file to `uploadUrl`, and later reads it from a short-lived `readUrl`.
 */
export interface FileStore {
  readonly name: string;
  /** Where the phone sends the file with PUT. Short-lived. */
  uploadUrl(key: string, origin: string): string;
  /** Where a file can be read from for a few minutes. */
  readUrl(key: string, origin: string): string;
  put(key: string, bytes: Buffer): Promise<void>;
  /** Missing files are not an error: deleting twice is fine. */
  remove(key: string): Promise<void>;
}
