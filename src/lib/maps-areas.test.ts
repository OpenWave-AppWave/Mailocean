import { describe, expect, it } from "vitest";
import { areasGeolocation } from "@/lib/maps-areas";
import { mapsMaxUsd, mapsPerSearch } from "@/lib/maps-cost";

const km = ([lng1, lat1]: number[], [lng2, lat2]: number[]) => {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
};

describe("map areas", () => {
  it("sends each circle as a closed polygon (lng, lat) around it, never cutting into it", () => {
    const areas = [
      { lat: 50.06, lng: 19.94, radiusKm: 10 },
      { lat: 52.23, lng: 21.01, radiusKm: 50 },
    ];
    const geo = areasGeolocation(areas);
    expect(geo.type).toBe("MultiPolygon");
    expect(geo.coordinates).toHaveLength(2);
    areas.forEach(({ lat, lng, radiusKm }, i) => {
      const [ring] = geo.coordinates[i];
      expect(ring[0]).toEqual(ring.at(-1));
      // Longitude first; every vertex lies just outside the circle.
      for (const point of ring) {
        const d = km(point, [lng, lat]);
        expect(d).toBeGreaterThanOrEqual(radiusKm * 0.995);
        expect(d).toBeLessThanOrEqual(radiusKm * 1.02);
      }
    });
  });

  it("charges each area its own share of places", () => {
    const base = { terms: ["a", "b"], perTerm: 50, minStars: "", withWebsite: true, skipClosed: false, emails: true };
    const area = { lat: 50, lng: 20, radiusKm: 5 };
    expect(mapsPerSearch(base)).toBe(50);
    expect(mapsPerSearch({ ...base, areas: [] })).toBe(50);
    expect(mapsPerSearch({ ...base, areas: [area, area, area] })).toBe(150);
    // 2 phrases × 50 places × 3 areas × $0.007 × 1.5
    expect(mapsMaxUsd({ ...base, areas: [area, area, area] })).toBe(3.15);
    expect(mapsMaxUsd(base)).toBe(1.05);
  });
});
