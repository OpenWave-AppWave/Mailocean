import type { MapsArea } from "@/lib/maps-areas";

// Apify prices for compass/crawler-google-places (FREE plan, USD per place): place, website contacts, each active filter.
const PLACE_PRICE = 0.004;
const CONTACTS_PRICE = 0.002;
const FILTER_PRICE = 0.001;
/** Places one search may bring (and pay for): more would be dropped when the results are stored. */
export const MAX_MAPS_PLACES = 1000;

export type MapsCostInput = { terms: string[]; perTerm: number; minStars: string; withWebsite: boolean; skipClosed: boolean; emails: boolean; areas?: MapsArea[] };

/** The actor's `maxCrawledPlacesPerSearch`: its limit counts per phrase across all areas of a run, so each area adds its own share. */
export const mapsPerSearch = (input: Pick<MapsCostInput, "perTerm" | "areas">) => input.perTerm * Math.max(1, input.areas?.length ?? 0);

export const mapsPlaces = (input: Pick<MapsCostInput, "terms" | "perTerm" | "areas">) => input.terms.length * mapsPerSearch(input);

/** The most a search can cost (the run's spend cap): every place charged with its options, × 1.5, at least $0.50. */
export function mapsMaxUsd(input: MapsCostInput) {
  const filters = [input.minStars !== "", input.withWebsite, input.skipClosed].filter(Boolean).length;
  const perPlace = PLACE_PRICE + (input.emails ? CONTACTS_PRICE : 0) + filters * FILTER_PRICE;
  // Rounded first: float noise (4.8000001) must not add a cent.
  return Math.max(0.5, Math.ceil(Number((mapsPlaces(input) * perPlace * 1.5 * 100).toFixed(6))) / 100);
}
