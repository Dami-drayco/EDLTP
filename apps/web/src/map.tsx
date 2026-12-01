import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Point } from "./models.js";

export const lagos = { lat: 6.45, lng: 3.4 };
export type Marker = Point & {
  id: string;
  label: string;
  size?: number;
  style: "unit" | "incident" | "pin" | "offline" | "reserved";
};
export function LiveMap({
  markers,
  pick,
  line,
}: {
  markers: Marker[];
  pick?: (point: Point) => void;
  line?: Point[];
}) {
  const node = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map>(null);
  const points = useRef(
    new Map<string, { marker: L.CircleMarker; animation?: number }>(),
  );
  const route = useRef<L.Polyline>(null);
  const select = useRef(pick);
  select.current = pick;
  useEffect(() => {
    if (!node.current) return;
    const instance = L.map(node.current).setView(lagos, 13);
    if (import.meta.env.MODE !== "test") {
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(instance);
    }
    instance.on("click", (e) => select.current?.(e.latlng));
    map.current = instance;
    const observer = new ResizeObserver(() => instance.invalidateSize());
    observer.observe(node.current);
    const active = points.current;
    return () => {
      observer.disconnect();
      for (const entry of active.values())
        if (entry.animation) cancelAnimationFrame(entry.animation);
      active.clear();
      instance.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    for (const [id, entry] of points.current) {
      if (!markers.some((marker) => marker.id === id)) {
        if (entry.animation) cancelAnimationFrame(entry.animation);
        entry.marker.remove();
        points.current.delete(id);
      }
    }
    const colors = {
      unit: "#2ac9b1",
      offline: "#8b9aa7",
      reserved: "#c86a2c",
      incident: "#d54b5a",
      pin: "#3577de",
    };
    for (const row of markers) {
      const color = colors[row.style];
      const label = document.createElement("span");
      label.textContent = row.label;
      const current = points.current.get(row.id);
      if (!current) {
        const marker = L.circleMarker(row, {
          radius: row.size ?? 8,
          color: "#ffffff",
          weight: 2,
          fillColor: color,
          fillOpacity: 1,
        })
          .addTo(instance)
          .bindTooltip(label);
        points.current.set(row.id, { marker });
        continue;
      }
      current.marker.setStyle({ fillColor: color }).setTooltipContent(label);
      const from = current.marker.getLatLng();
      if (from.lat === row.lat && from.lng === row.lng) continue;
      if (current.animation) cancelAnimationFrame(current.animation);
      const at = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - at) / 550);
        current.marker.setLatLng([
          from.lat + (row.lat - from.lat) * t,
          from.lng + (row.lng - from.lng) * t,
        ]);
        if (t < 1) current.animation = requestAnimationFrame(step);
      };
      current.animation = requestAnimationFrame(step);
    }
  }, [markers]);
  useEffect(() => {
    route.current?.remove();
    route.current =
      map.current && line && line.length > 1
        ? L.polyline(line, { color: "#4274de", weight: 3 }).addTo(map.current)
        : null;
  }, [line]);
  return <div className="map" ref={node} aria-label="Live map" />;
}
