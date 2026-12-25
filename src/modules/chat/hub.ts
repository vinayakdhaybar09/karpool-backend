/** What the server tells a signed-in app. Sending always goes through REST. */
export type RealtimeEvent =
  | { type: 'message.new'; conversationId: string; message: ChatMessage }
  | { type: 'conversation.read'; conversationId: string }
  /** Something was added to the notification list: ask for it again. */
  | { type: 'notification.new' }
  /** A request or ride of yours changed, so lists and counts may be stale. */
  | { type: 'ride.changed'; rideId?: string };

export interface ChatMessage {
  id: string;
  conversationId: string;
  mine: boolean;
  text: string;
  createdAt: string;
}

export interface Listener {
  sessionId: string;
  send(event: RealtimeEvent): void;
  close(code: number, reason: string): void;
}

export interface Realtime {
  publish(userId: string, event: RealtimeEvent): void;
}

/**
 * The open sockets, by person. In memory, which is right for one server. Several servers would
 * need PostgreSQL LISTEN/NOTIFY or Redis to pass events between them (architecture.md section 10).
 */
export function createHub() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    /** Starts delivering to a socket. Returns the function that stops it. */
    add(userId: string, listener: Listener): () => void {
      const set = listeners.get(userId) ?? new Set();
      set.add(listener);
      listeners.set(userId, set);
      return () => {
        set.delete(listener);
        if (!set.size && listeners.get(userId) === set) listeners.delete(userId);
      };
    },

    /** To every device the person has open. A socket that fails is left for its own close. */
    publish(userId: string, event: RealtimeEvent): void {
      for (const listener of listeners.get(userId) ?? []) {
        try {
          listener.send(event);
        } catch {
          // Closed sockets remove themselves.
        }
      }
    },

    /** The session ended (signed out, or its refresh token was reused): its sockets close. */
    closeSession(sessionId: string): void {
      for (const set of [...listeners.values()]) {
        for (const listener of [...set]) {
          if (listener.sessionId === sessionId) listener.close(4401, 'Signed out');
        }
      }
    },

    /** How many sockets are open. For tests and logs. */
    count(): number {
      let n = 0;
      for (const set of listeners.values()) n += set.size;
      return n;
    },
  };
}

export type Hub = ReturnType<typeof createHub>;
