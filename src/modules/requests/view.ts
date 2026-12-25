export type Role = 'driver' | 'rider';
export type Status = 'waiting' | 'accepted' | 'declined' | 'withdrawn' | 'cancelled' | 'expired';

/** What is saved about a request, the same for both people. */
export interface RequestFacts {
  sentBy: Role;
  status: Status;
  closeReason: 'ride_full' | 'found_ride' | null;
  cancelledBy: Role | null;
}

export interface RequestView {
  direction: 'sent' | 'received';
  status: Status;
  reason?: 'ride_full' | 'found_ride';
  cancelledBy?: 'you' | 'them';
}

/** Who caused an automatic close: a full car is the driver's doing, a rider who found a ride is theirs. */
const closer = { ride_full: 'driver', found_ride: 'rider' } as const;

/**
 * One request, as one of its two people sees it (docs/frontend-analysis.md, section 5.1).
 *
 * Waiting, accepted, declined, withdrawn and expired look the same to both. Giving up a seat is
 * "you" for the one who did it. When Karpool closes a request, the person who caused it sees their
 * own side of it (withdrawn if they asked, declined if they were asked) and the other sees the opposite.
 * Only the rider hears "found_ride", and only about themselves: a driver is not told why.
 */
export function viewOf(facts: RequestFacts, viewer: Role): RequestView {
  const direction = facts.sentBy === viewer ? 'sent' : 'received';
  if (facts.status === 'cancelled') {
    return {
      direction,
      status: 'cancelled',
      cancelledBy: facts.cancelledBy === viewer ? 'you' : 'them',
    };
  }
  if (facts.closeReason) {
    const caused = closer[facts.closeReason] === viewer;
    const asked = direction === 'sent';
    return {
      direction,
      status: caused === asked ? 'withdrawn' : 'declined',
      ...(facts.closeReason === 'ride_full' || caused ? { reason: facts.closeReason } : {}),
    };
  }
  return { direction, status: facts.status };
}
