/** A search area marked on the map: a circle around a point. */
export type MapsArea = { lat: number; lng: number; radiusKm: number };

export const MAX_AREAS = 10;
export const MIN_RADIUS_KM = 1;
export const MAX_RADIUS_KM = 50;
export const DEFAULT_RADIUS_KM = 5;
// Web Mercator maps (Google Maps, OSM tiles) end at ±85.05°.
export const MAX_LAT = 85;

const SIDES = 32;
const EARTH_KM = 6371;
const round = (v: number) => Math.round(v * 1e6) / 1e6;

/**
 * The actor takes one `customGeolocation` per run and a GeoJSON Point with `radiusKm` is a single circle,
 * so several circles go as one MultiPolygon, each circle as a 32-sided polygon (lng, lat; ring closed, counter-clockwise).
 * shortcut: circles crossing the antimeridian or a pole are not split, fine for Europe; split them if the team searches there.
 */
export function areasGeolocation(areas: MapsArea[]) {
  return {
    type: "MultiPolygon" as const,
    coordinates: areas.map(({ lat, lng, radiusKm }) => {
      // Vertices on a slightly bigger circle, so the polygon's edges touch the circle instead of cutting into it.
      const r = ((radiusKm / Math.cos(Math.PI / SIDES) / EARTH_KM) * 180) / Math.PI;
      const ring = Array.from({ length: SIDES + 1 }, (_, i) => {
        const angle = (2 * Math.PI * (i % SIDES)) / SIDES;
        return [round(lng + (r * Math.cos(angle)) / Math.cos((lat * Math.PI) / 180)), round(lat + r * Math.sin(angle))];
      });
      return [ring];
    }),
  };
}
