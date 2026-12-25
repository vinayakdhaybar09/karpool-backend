import { and, desc, eq, isNull } from 'drizzle-orm';
import { afterCommit } from '../../db/after-commit.ts';
import type { Orm } from '../../db/client.ts';
import { notifications } from '../../db/schema.ts';
import type { PushSender } from '../../providers/push/index.ts';
import type { Realtime } from '../chat/hub.ts';
import { NOTIFICATION_KINDS, type AppNotification } from './schemas.ts';

export interface NewNotification {
  userId: string;
  kind: (typeof NOTIFICATION_KINDS)[number];
  /** Always the reader's own ride, and so are the place names in the message. */
  rideId: string;
  title: string;
  message: string;
  /** Saying the same thing twice stores it once. */
  dedupeKey: string;
}

export function createNotificationService(db: Orm, push: PushSender, realtime?: Realtime) {
  return {
    /**
     * Stores a notification and asks the push sender to deliver it. Pass the open transaction,
     * so a notification never outlives a change that was rolled back.
     * Push is only logged for now; Phase 13 sends it after the transaction ends.
     * Returns false when the same notification was already stored.
     */
    async notify(executor: Orm, n: NewNotification): Promise<boolean> {
      const [row] = await executor
        .insert(notifications)
        .values(n)
        .onConflictDoNothing({ target: notifications.dedupeKey })
        .returning({ id: notifications.id });
      if (!row) return false;
      await push.send(n.userId, { title: n.title, message: n.message, rideId: n.rideId });
      // An open app is told after the commit, so that asking again finds it. It gets no content.
      afterCommit(() => {
        realtime?.publish(n.userId, { type: 'notification.new' });
        realtime?.publish(n.userId, { type: 'ride.changed', rideId: n.rideId });
      });
      return true;
    },

    async list(userId: string): Promise<AppNotification[]> {
      const rows = await db
        .select()
        .from(notifications)
        .where(eq(notifications.userId, userId))
        .orderBy(desc(notifications.createdAt))
        .limit(200);
      return rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        rideId: r.rideId ?? undefined,
        title: r.title,
        message: r.message,
        createdAt: r.createdAt.toISOString(),
        read: r.readAt !== null,
      }));
    },

    async markAllRead(userId: string, at: Date): Promise<void> {
      await db
        .update(notifications)
        .set({ readAt: at })
        .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
    },
  };
}

export type NotificationService = ReturnType<typeof createNotificationService>;
