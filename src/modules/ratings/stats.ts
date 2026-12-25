import { sql, type SQL } from 'drizzle-orm';

/**
 * An average is shown only from the third rating. With one or two, whoever gave them could be worked out,
 * and nobody may see who gave which rating.
 */
export const MIN_REVIEWS = 3;
/** A rating can be given for this long after the ride ended. */
export const RATING_WINDOW_MS = 7 * 24 * 3_600_000;

/** Select columns `reviews` and `rating_avg` for the person whose id the expression gives. */
export const ratingColumns = (userId: SQL | string) => sql`
  (select count(rt.stars)::int from ratings rt where rt.ratee_id = ${userId}) as reviews,
  (select avg(rt.stars)::float from ratings rt where rt.ratee_id = ${userId}) as rating_avg`;

/**
 * What a profile or match shows: how many ratings there are, and the average only from the third.
 * The count says nothing about who rated or how; the average of one or two would.
 */
export function shownRating(reviews: number, average: number | null) {
  if (reviews < MIN_REVIEWS || average === null) return { reviews };
  return { rating: Math.round(average * 10) / 10, reviews };
}
