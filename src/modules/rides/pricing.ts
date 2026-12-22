/** Ported from the app's src/lib/pricing.ts. Change both together. */
export const IRS_CENTS_PER_MILE = 70;
const SUGGESTED_CENTS_PER_MILE = 20;
const PRICE_STEP_CENTS = 50;
const MIN_PRICE_CENTS = 100;
const METERS_PER_MILE = 1609.344;

const roundTo = (cents: number) => Math.round(cents / PRICE_STEP_CENTS) * PRICE_STEP_CENTS;
const floorTo = (cents: number) => Math.floor(cents / PRICE_STEP_CENTS) * PRICE_STEP_CENTS;

/** The suggested price per seat and the range a driver may set. */
export function suggestPrice(distanceM: number, seats = 1) {
  const miles = distanceM / METERS_PER_MILE;
  // All seats together stay under what the trip costs the driver.
  const max = Math.max(MIN_PRICE_CENTS, floorTo((miles * IRS_CENTS_PER_MILE) / Math.max(1, seats)));
  const suggested = Math.min(
    max,
    Math.max(MIN_PRICE_CENTS, roundTo(miles * SUGGESTED_CENTS_PER_MILE)),
  );
  const min = Math.min(suggested, Math.max(MIN_PRICE_CENTS, roundTo(suggested * 0.5)));
  return { suggested, min, max };
}
