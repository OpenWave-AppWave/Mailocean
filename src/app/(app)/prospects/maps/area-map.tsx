"use client";

import "leaflet/dist/leaflet.css";
import L from "leaflet";
import { X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SteadyList } from "@/components/steady-list";
import { DEFAULT_RADIUS_KM, MAX_AREAS, MAX_LAT, MAX_RADIUS_KM, MIN_RADIUS_KM, type MapsArea } from "@/lib/maps-areas";

// Leaflet reads `window` on import: this module is loaded only in the browser (next/dynamic, ssr: false).
export default function AreaMap({ areas, onChange }: { areas: MapsArea[]; onChange: (areas: MapsArea[]) => void }) {
  const t = useTranslations("prospects.maps");
  const format = useFormatter();
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const circles = useRef<L.LayerGroup | null>(null);
  // One for each area, so that a second Enter on "Remove" does not find itself on the next one.
  const [keys, setKeys] = useState(() => areas.map((_, i) => i));

  const add = (point: L.LatLng) => {
    if (areas.length >= MAX_AREAS) return;
    // A click on a repeated world copy gives longitudes past ±180.
    const { lat, lng } = point.wrap();
    const round = (v: number) => Math.round(v * 1e5) / 1e5;
    onChange([...areas, { lat: round(Math.min(MAX_LAT, Math.max(-MAX_LAT, lat))), lng: round(lng), radiusKm: DEFAULT_RADIUS_KM }]);
    setKeys([...keys, (keys.at(-1) ?? 0) + 1]);
  };
  const onMapClick = useEffectEvent((event: L.LeafletMouseEvent) => add(event.latlng));

  useEffect(() => {
    if (!box.current) return;
    const created = L.map(box.current, { center: [52, 19.4], zoom: 6, zoomControl: false });
    L.control.zoom({ zoomInTitle: t("zoomIn"), zoomOutTitle: t("zoomOut") }).addTo(created);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      // The app sends no Referer cross-origin (Referrer-Policy: same-origin); OSM's tile policy requires one.
      referrerPolicy: "strict-origin-when-cross-origin",
    }).addTo(created);
    circles.current = L.layerGroup().addTo(created);
    created.on("click", (event) => onMapClick(event));
    map.current = created;
    return () => {
      created.remove();
      map.current = null;
      circles.current = null;
    };
  }, [t]);

  // `t` too: a new map (locale change) needs its circles drawn again.
  useEffect(() => {
    const group = circles.current;
    if (!group) return;
    group.clearLayers();
    for (const a of areas) L.circle([a.lat, a.lng], { radius: a.radiusKm * 1000, interactive: false, className: "stroke-chart-1 fill-chart-1", weight: 2, fillOpacity: 0.2 }).addTo(group);
  }, [areas, t]);

  return (
    <div className="grid gap-3">
      <div
        ref={box}
        role="region"
        aria-label={t("mapLabel")}
        aria-describedby="maps-areas-help"
        // isolate: Leaflet's panes (z-index 400+) must not cover menus and dialogs.
        className="isolate h-72 overflow-hidden border sm:h-80"
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" disabled={areas.length >= MAX_AREAS} onClick={() => map.current && add(map.current.getCenter())}>
          {t("addAtCentre")}
        </Button>
        <p id="maps-areas-help" className="text-xs text-muted-foreground">
          {areas.length >= MAX_AREAS ? t("areasFull", { max: MAX_AREAS }) : t("areasHelp", { max: MAX_AREAS })}
        </p>
      </div>
      {areas.length > 0 && (
        <SteadyList>
          <ul className="divide-y divide-border" aria-label={t("areaList")}>
            {areas.map((a, i) => (
              <li key={keys[i]} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
                <span className="text-sm">
                  <span className="font-medium">{t("areaName", { n: i + 1 })}</span>{" "}
                  <span className="text-xs text-text-secondary tabular-nums">
                    {format.number(a.lat, { maximumFractionDigits: 4 })}, {format.number(a.lng, { maximumFractionDigits: 4 })}
                  </span>
                </span>
                <div className="flex items-center gap-2 text-sm">
                  <label htmlFor={`maps-area-${i}`}>{t.rich("radius", { n: i + 1, hidden: (chunks) => <span className="sr-only">{chunks}</span> })}</label>
                  <input
                    id={`maps-area-${i}`}
                    type="range"
                    className="w-36 accent-foreground"
                    min={MIN_RADIUS_KM}
                    max={MAX_RADIUS_KM}
                    step={1}
                    value={a.radiusKm}
                    aria-valuetext={t("km", { km: a.radiusKm })}
                    onChange={(e) => onChange(areas.map((x, j) => (j === i ? { ...x, radiusKm: Number(e.target.value) } : x)))}
                  />
                  <span aria-hidden className="w-12 tabular-nums">
                    {t("km", { km: a.radiusKm })}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto"
                  aria-label={t("removeArea", { n: i + 1 })}
                  onClick={() => {
                    onChange(areas.filter((_, j) => j !== i));
                    setKeys(keys.filter((_, j) => j !== i));
                  }}
                >
                  <X aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        </SteadyList>
      )}
    </div>
  );
}
