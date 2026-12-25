import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { afterCommit } from '../../db/after-commit.ts';
import type { Orm } from '../../db/client.ts';
import { transact } from '../../db/locks.ts';
import {
  blocks,
  conversationMembers,
  conversations,
  messages,
  profiles,
  rides,
  users,
  workEmails,
} from '../../db/schema.ts';
import { HttpError } from '../../http/errors.ts';
import type { RateLimiter } from '../../http/rate-limit.ts';
import { shortName } from '../../lib/names.ts';
import { photoPath } from '../uploads/keys.ts';
import type { ChatMessage, Realtime } from './hub.ts';
import type { Conversation } from './schemas.ts';

/** A chat stays writable this long after a shared ride ended. */
const WRITE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PAGE = 50;
const SEND_LIMIT = { max: 30, windowMs: 60_000 };

const noChat = () => new HttpError(404, 'This chat no longer exists.');
const closed = () => new HttpError(403, 'You have no ride together, so this chat is closed.');
const noRide = () => new HttpError(404, 'This ride is no longer available.');
const isId = (id: string) => z.uuid().safeParse(id).success;

type MessageRow = typeof messages.$inferSelect;
const viewOf = (row: MessageRow, viewerId: string): ChatMessage => ({
  id: row.id,
  conversationId: row.conversationId,
  mine: row.senderId === viewerId,
  text: row.text,
  createdAt: row.createdAt.toISOString(),
});

export interface ChatDependencies {
  db: Orm;
  realtime: Realtime;
  limiter: RateLimiter;
  now: () => Date;
}

export function createChatService({ db, realtime, limiter, now }: ChatDependencies) {
  /** The people this person may write to now: a waiting request, or a shared ride not long over. */
  async function writableWith(executor: Orm, viewerId: string): Promise<Set<string>> {
    const cutoff = new Date(now().getTime() - WRITE_DAYS * DAY_MS).toISOString();
    const { rows } = await executor.execute(sql`
      select distinct case when o.user_id = ${viewerId}::uuid then s.user_id else o.user_id end as other
      from ride_requests r
      join rides o on o.id = r.offer_ride_id
      join rides s on s.id = r.seek_ride_id
      where (o.user_id = ${viewerId}::uuid or s.user_id = ${viewerId}::uuid)
        and (
          (r.status = 'waiting' and o.status = 'upcoming' and s.status = 'upcoming')
          or (r.status = 'accepted' and (
            o.status = 'upcoming' or (o.status = 'completed' and o.ended_at > ${cutoff}::timestamptz)
          ))
        )`);
    const others = new Set((rows as { other: string }[]).map((r) => r.other));
    if (!others.size) return others;
    // Blocking, by either person, ends writing. Nobody is told which of them did it.
    const blocked = await executor
      .select({ a: blocks.blockerId, b: blocks.blockedId })
      .from(blocks)
      .where(or(eq(blocks.blockerId, viewerId), eq(blocks.blockedId, viewerId)));
    for (const { a, b } of blocked) others.delete(a === viewerId ? b : a);
    return others;
  }

  async function blockedBy(executor: Orm, viewerId: string, otherId: string) {
    const rows = await executor
      .select({ blocker: blocks.blockerId })
      .from(blocks)
      .where(
        or(
          and(eq(blocks.blockerId, viewerId), eq(blocks.blockedId, otherId)),
          and(eq(blocks.blockerId, otherId), eq(blocks.blockedId, viewerId)),
        ),
      );
    return {
      me: rows.some((r) => r.blocker === viewerId),
      them: rows.some((r) => r.blocker === otherId),
    };
  }

  /** One of your chats. Not yours, or with someone you blocked or who has left, is "gone". */
  async function mine(executor: Orm, viewerId: string, id: string) {
    if (!isId(id)) throw noChat();
    const [row] = await executor
      .select({
        low: conversations.userLow,
        high: conversations.userHigh,
        readSeq: conversationMembers.readSeq,
      })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(
        and(eq(conversationMembers.conversationId, id), eq(conversationMembers.userId, viewerId)),
      );
    if (!row) throw noChat();
    const otherId = row.low === viewerId ? row.high : row.low;
    const [other] = await executor
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, otherId), isNull(users.deletedAt)));
    const block = await blockedBy(executor, viewerId, otherId);
    if (!other || block.me) throw noChat();
    return { otherId, readSeq: row.readSeq };
  }

  async function newestSeq(executor: Orm, conversationId: string): Promise<number> {
    const [row] = await executor
      .select({ seq: messages.seq })
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(desc(messages.seq))
      .limit(1);
    return row?.seq ?? 0;
  }

  /** Moves your read mark forward. Returns whether it moved. */
  async function readUpTo(executor: Orm, viewerId: string, conversationId: string, seq: number) {
    const moved = await executor
      .update(conversationMembers)
      .set({ readSeq: seq })
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, viewerId),
          lt(conversationMembers.readSeq, seq),
        ),
      )
      .returning({ id: conversationMembers.conversationId });
    return moved.length > 0;
  }

  /** Your chats, or just one of them, as the app shows them. */
  async function views(viewerId: string, only?: string): Promise<Conversation[]> {
    const rows = await db
      .select({
        id: conversations.id,
        low: conversations.userLow,
        high: conversations.userHigh,
        createdAt: conversations.createdAt,
        rideId: conversationMembers.rideId,
        readSeq: conversationMembers.readSeq,
      })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(
        and(
          eq(conversationMembers.userId, viewerId),
          only ? eq(conversationMembers.conversationId, only) : undefined,
        ),
      );
    if (!rows.length) return [];
    const withOther = rows.map((r) => ({ ...r, otherId: r.low === viewerId ? r.high : r.low }));

    const iBlocked = await db
      .select({ id: blocks.blockedId })
      .from(blocks)
      .where(eq(blocks.blockerId, viewerId));
    const hidden = new Set(iBlocked.map((b) => b.id));
    const shown = withOther.filter((r) => !hidden.has(r.otherId));
    if (!shown.length) return [];

    const people = await db
      .select({
        user: users,
        designation: profiles.designation,
        verified: sql<boolean>`${workEmails.userId} is not null`,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .leftJoin(workEmails, eq(workEmails.userId, users.id))
      .where(
        and(inArray(users.id, [...new Set(shown.map((r) => r.otherId))]), isNull(users.deletedAt)),
      );
    const personOf = new Map(people.map((p) => [p.user.id, p]));
    const ids = shown.map((r) => r.id);

    const last = new Map<string, { text: string; at: Date }>();
    const lastRows = await db.execute(sql`
      select distinct on (conversation_id) conversation_id, text, created_at
      from messages where conversation_id in ${ids}
      order by conversation_id, seq desc`);
    for (const r of lastRows.rows as {
      conversation_id: string;
      text: string;
      created_at: Date;
    }[]) {
      last.set(r.conversation_id, { text: r.text, at: new Date(r.created_at) });
    }
    const unread = new Map<string, number>();
    const unreadRows = await db.execute(sql`
      select m.conversation_id, count(*)::int as n
      from messages m
      join conversation_members cm on cm.conversation_id = m.conversation_id and cm.user_id = ${viewerId}::uuid
      where m.conversation_id in ${ids} and m.sender_id <> ${viewerId}::uuid and m.seq > cm.read_seq
      group by m.conversation_id`);
    for (const r of unreadRows.rows as { conversation_id: string; n: number }[]) {
      unread.set(r.conversation_id, r.n);
    }

    const rideIds = shown.flatMap((r) => (r.rideId ? [r.rideId] : []));
    const places = rideIds.length
      ? await db
          .select({ id: rides.id, from: rides.fromPlace, to: rides.toPlace })
          .from(rides)
          .where(inArray(rides.id, rideIds))
      : [];
    const titleOf = new Map(places.map((p) => [p.id, `${p.from.name} → ${p.to.name}`]));
    const writable = await writableWith(db, viewerId);

    const out: Conversation[] = [];
    for (const r of shown) {
      const person = personOf.get(r.otherId);
      if (!person) continue; // The other person left.
      const lastMessage = last.get(r.id);
      out.push({
        id: r.id,
        personId: r.otherId,
        canSend: writable.has(r.otherId),
        name: shortName(person.user.firstName, person.user.lastName),
        company: person.user.companyName || undefined,
        role: person.designation || undefined,
        photoUrl: photoPath(person.user.photoKey),
        gender: person.user.gender ?? 'undisclosed',
        workEmailVerified: person.verified,
        context: (r.rideId && titleOf.get(r.rideId)) || '',
        lastMessage: lastMessage?.text ?? '',
        lastAt: (lastMessage?.at ?? r.createdAt).toISOString(),
        unread: unread.get(r.id) ?? 0,
      });
    }
    return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }

  return {
    list: (viewerId: string) => views(viewerId),

    /** Opens the chat with the owner of a ride, or returns the one that exists. */
    async start(viewerId: string, rideId: string, matchId: string): Promise<Conversation> {
      if (!isId(rideId) || !isId(matchId)) throw noRide();
      const [own] = await db
        .select({ id: rides.id })
        .from(rides)
        .where(and(eq(rides.id, rideId), eq(rides.userId, viewerId)));
      const [theirs] = await db
        .select({ userId: rides.userId })
        .from(rides)
        .innerJoin(users, eq(users.id, rides.userId))
        .where(and(eq(rides.id, matchId), isNull(users.deletedAt)));
      if (!own || !theirs || theirs.userId === viewerId) throw noRide();
      const otherId = theirs.userId;

      const block = await blockedBy(db, viewerId, otherId);
      if (block.me) throw new HttpError(403, 'You have blocked this person.');
      if (block.them) throw noRide();

      const [low, high] = viewerId < otherId ? [viewerId, otherId] : [otherId, viewerId];
      const [existing] = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(and(eq(conversations.userLow, low), eq(conversations.userHigh, high)));
      if (!existing && !(await writableWith(db, viewerId)).has(otherId)) {
        throw new HttpError(403, 'Send a request first. Then you can message each other.');
      }

      const id = await transact(db, async (tx) => {
        // Both people may start it at the same moment: one row wins, the other finds it.
        await tx
          .insert(conversations)
          .values({ userLow: low, userHigh: high })
          .onConflictDoNothing();
        const [row] = await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(and(eq(conversations.userLow, low), eq(conversations.userHigh, high)));
        if (!row) throw noChat();
        // Both people may be here at once. One waits for the other, so that they cannot each
        // hold one member row and wait for the other's.
        await tx.select().from(conversations).where(eq(conversations.id, row.id)).for('update');
        await tx
          .insert(conversationMembers)
          .values({ conversationId: row.id, userId: viewerId, rideId })
          .onConflictDoUpdate({
            target: [conversationMembers.conversationId, conversationMembers.userId],
            set: { rideId },
          });
        await tx
          .insert(conversationMembers)
          .values({ conversationId: row.id, userId: otherId, rideId: matchId })
          .onConflictDoUpdate({
            target: [conversationMembers.conversationId, conversationMembers.userId],
            set: { rideId: sql`coalesce(${conversationMembers.rideId}, ${matchId}::uuid)` },
          });
        return row.id;
      });
      const [view] = await views(viewerId, id);
      if (!view) throw noChat();
      return view;
    },

    /**
     * A page of messages, oldest first. Without `before` it is the newest page, and reading it
     * marks the chat read. Older pages leave the read mark alone.
     */
    async messages(
      viewerId: string,
      id: string,
      page: { before?: string; limit?: number },
    ): Promise<ChatMessage[]> {
      await mine(db, viewerId, id);
      let beforeSeq: number | undefined;
      if (page.before !== undefined) {
        const [found] = isId(page.before)
          ? await db
              .select({ seq: messages.seq })
              .from(messages)
              .where(and(eq(messages.id, page.before), eq(messages.conversationId, id)))
          : [];
        if (!found) throw new HttpError(404, 'That message was not found.');
        beforeSeq = found.seq;
      }
      const rows = await db
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, id),
            beforeSeq === undefined ? undefined : lt(messages.seq, beforeSeq),
          ),
        )
        .orderBy(desc(messages.seq))
        .limit(page.limit ?? DEFAULT_PAGE);
      rows.reverse();
      if (beforeSeq === undefined) {
        const newest = rows.at(-1)?.seq ?? (await newestSeq(db, id));
        if (await readUpTo(db, viewerId, id, newest)) {
          realtime.publish(viewerId, { type: 'conversation.read', conversationId: id });
        }
      }
      return rows.map((r) => viewOf(r, viewerId));
    },

    async send(
      viewerId: string,
      id: string,
      text: string,
      clientId?: string,
    ): Promise<ChatMessage> {
      await limiter.take(`chat:${viewerId}`, SEND_LIMIT);
      return transact(db, async (tx) => {
        const { otherId } = await mine(tx, viewerId, id);
        if (clientId) {
          // The same message sent again, after a reply that never arrived.
          const [again] = await tx
            .select()
            .from(messages)
            .where(
              and(
                eq(messages.conversationId, id),
                eq(messages.senderId, viewerId),
                eq(messages.clientId, clientId),
              ),
            );
          if (again) return viewOf(again, viewerId);
        }
        if (!(await writableWith(tx, viewerId)).has(otherId)) throw closed();

        const [stored] = await tx
          .insert(messages)
          .values({ conversationId: id, senderId: viewerId, text, clientId })
          .onConflictDoNothing()
          .returning();
        if (!stored) {
          // Two sends with one clientId at once: the other one won.
          const [winner] = await tx
            .select()
            .from(messages)
            .where(
              and(
                eq(messages.conversationId, id),
                eq(messages.senderId, viewerId),
                eq(messages.clientId, clientId ?? ''),
              ),
            );
          if (!winner) throw closed();
          return viewOf(winner, viewerId);
        }
        // What you just wrote is read by you.
        await readUpTo(tx, viewerId, id, stored.seq);
        afterCommit(() => {
          realtime.publish(otherId, {
            type: 'message.new',
            conversationId: id,
            message: viewOf(stored, otherId),
          });
          // Your other devices see it too. The one that sent it already has it from the reply.
          realtime.publish(viewerId, {
            type: 'message.new',
            conversationId: id,
            message: viewOf(stored, viewerId),
          });
        });
        return viewOf(stored, viewerId);
      });
    },

    async markRead(viewerId: string, id: string): Promise<void> {
      await mine(db, viewerId, id);
      if (await readUpTo(db, viewerId, id, await newestSeq(db, id))) {
        realtime.publish(viewerId, { type: 'conversation.read', conversationId: id });
      }
    },
  };
}

export type ChatService = ReturnType<typeof createChatService>;
