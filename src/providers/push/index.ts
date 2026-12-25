export interface Push {
  title: string;
  message: string;
  /** The ride to open when it is tapped: the reader's own. */
  rideId?: string;
}

/** The real version (Expo push) arrives in Phase 13. */
export interface PushSender {
  send(userId: string, push: Push): Promise<void>;
}
