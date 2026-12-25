/** Every distance and time that decides who matches. Change them here and nowhere else. */

/** A rider's start and end must both be this close to the driver's open line. */
export const NEAR_ROUTE_M = 5_000;

/** The driver reaches the pickup within this long of the rider's time. */
export const TIME_WINDOW_MS = 30 * 60_000;

/** A rider is on the road at least this far, so pickup and drop are not the same stop. */
export const MIN_RIDE_ALONG_M = 100;

/** Only rides this soon after another can match, which lets the time index do the first cut. */
export const MAX_TRIP_HOURS = 12;

/** A ride that left this long ago and never started can no longer be joined. */
export const GRACE_MS = 15 * 60_000;

export const MAX_MATCHES = 100;
