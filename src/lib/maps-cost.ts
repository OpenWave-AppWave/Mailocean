// Apify prices for compass/crawler-google-places (FREE plan, USD per place): place, website contacts, each active filter.
const PLACE_PRICE = 0.004;
const CONTACTS_PRICE = 0.002;
const FILTER_PRICE = 0.001;

export type MapsCostInput = { terms: string[]; perTerm: number; minStars: string; withWebsite: boolean; skipClosed: boolean; emails: boolean };

/** The most a search can cost (the run's spend cap): every place charged with its options, × 1.5, at least $0.50. */
export function mapsMaxUsd(input: MapsCostInput) {
  const filters = [input.minStars !== "", input.withWebsite, input.skipClosed].filter(Boolean).length;
  const perPlace = PLACE_PRICE + (input.emails ? CONTACTS_PRICE : 0) + filters * FILTER_PRICE;
  // Rounded first: float noise (4.8000001) must not add a cent.
  return Math.max(0.5, Math.ceil(Number((input.terms.length * input.perTerm * perPlace * 1.5 * 100).toFixed(6))) / 100);
}
