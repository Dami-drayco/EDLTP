import { useCallback, useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { formatDistance, formatDuration, type RoadRoute } from "./geo.js";
import type { Point } from "./models.js";

export const lagos = { lat: 6.45, lng: 3.4 };

export type Marker = Point & {
  id: string;
  label: string;
  size?: number;
  style: "unit" | "incident" | "pin" | "offline" | "reserved";
};

function createBadgeElement(
  route: RoadRoute,
  selected: boolean,
  onSelect?: () => void,
) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = selected ? "route-badge active" : "route-badge alt";
  el.title = route.summary;

  const eta = document.createElement("span");
  eta.className = "route-badge-eta";
  eta.textContent = formatDuration(route.durationSeconds);

  const dist = document.createElement("span");
  dist.className = "route-badge-dist";
  dist.textContent = formatDistance(route.distanceMeters);

  el.append(eta, dist);
  if (onSelect) {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      onSelect();
    });
  }
  return el;
}

export function LiveMap({
  markers,
  pick,
  line,
  userLocation,
  routes,
  selectedRouteIndex = 0,
  onSelectRoute,
  focusKey,
  onLocate,
}: {
  markers: Marker[];
  pick?: (point: Point) => void;
  line?: Point[];
  userLocation?: Point | null;
  routes?: RoadRoute[];
  selectedRouteIndex?: number;
  onSelectRoute?: (index: number) => void;
  focusKey?: string;
  onLocate?: () => void;
}) {
  const node = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map>(null);
  const points = useRef(
    new Map<string, { marker: L.CircleMarker; animation?: number }>(),
  );
  const routeLayer = useRef<L.LayerGroup | null>(null);
  const userMarker = useRef<L.Marker | null>(null);
  const fallbackLine = useRef<L.Polyline | null>(null);
  const centeredOnUser = useRef(false);
  const lastFittedKey = useRef<string>("");
  const select = useRef(pick);
  select.current = pick;
  const selectRouteRef = useRef(onSelectRoute);
  selectRouteRef.current = onSelectRoute;

  useEffect(() => {
    if (!node.current) return;
    const instance = L.map(node.current, { zoomControl: false }).setView(lagos, 13);
    L.control.zoom({ position: "bottomright" }).addTo(instance);
    if (import.meta.env.MODE !== "test") {
      L.tileLayer("/api/geo/tile/{z}/{x}/{y}?v=2", {
        maxZoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(instance);
    }
    routeLayer.current = L.layerGroup().addTo(instance);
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
      userMarker.current?.remove();
      userMarker.current = null;
      routeLayer.current?.clearLayers();
      routeLayer.current = null;
      fallbackLine.current?.remove();
      fallbackLine.current = null;
      instance.remove();
      map.current = null;
    };
  }, []);

  // Center once when live GPS first locks in (unless a route already focused)
  useEffect(() => {
    const instance = map.current;
    if (!instance || !userLocation) return;
    if (!centeredOnUser.current && (!routes || routes.length === 0)) {
      centeredOnUser.current = true;
      instance.setView([userLocation.lat, userLocation.lng], 14, {
        animate: false,
      });
    }
  }, [userLocation, routes]);

  // Render "Your location" dot + label
  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    userMarker.current?.remove();
    userMarker.current = null;
    if (!userLocation) return;

    const wrap = document.createElement("div");
    wrap.className = "user-loc-marker";
    const label = document.createElement("span");
    label.className = "user-loc-label";
    label.textContent = "Your location";
    const dot = document.createElement("span");
    dot.className = "user-loc-dot";
    wrap.append(label, dot);

    userMarker.current = L.marker([userLocation.lat, userLocation.lng], {
      interactive: false,
      zIndexOffset: 500,
      icon: L.divIcon({
        className: "user-loc-icon",
        html: wrap,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      }),
    }).addTo(instance);
  }, [userLocation]);

  // Render interactive unit / incident / pin markers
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
      unit: "#c94c4c",
      offline: "#64748b",
      reserved: "#d97706",
      incident: "#d64541",
      pin: "#d64541",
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
          weight: 2.5,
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

  const fitMap = useCallback(
    (animate = true) => {
      const instance = map.current;
      if (!instance) return;
      const pts: [number, number][] = [];
      const activeRoute = routes?.[selectedRouteIndex] ?? routes?.[0];
      if (activeRoute && activeRoute.coordinates.length > 1) {
        for (const c of activeRoute.coordinates) pts.push([c.lat, c.lng]);
      } else {
        for (const m of markers) pts.push([m.lat, m.lng]);
        if (userLocation) pts.push([userLocation.lat, userLocation.lng]);
      }
      if (pts.length >= 2) {
        instance.fitBounds(L.latLngBounds(pts), {
          padding: [48, 48],
          maxZoom: 16,
          animate,
        });
      } else if (pts[0]) {
        instance.setView(pts[0], 14, { animate });
      }
    },
    [routes, selectedRouteIndex, markers, userLocation],
  );

  // Render road routes + clickable ETA badges (and optional straight-line fallback)
  useEffect(() => {
    const instance = map.current;
    const layer = routeLayer.current;
    if (!instance || !layer) return;
    layer.clearLayers();
    fallbackLine.current?.remove();
    fallbackLine.current = null;

    if (routes && routes.length > 0) {
      const ordered = routes
        .map((r, index) => ({ r, index }))
        .sort((a, b) =>
          a.index === selectedRouteIndex
            ? 1
            : b.index === selectedRouteIndex
              ? -1
              : 0,
        );

      for (const { r, index } of ordered) {
        if (r.coordinates.length < 2) continue;
        const isSelected = index === selectedRouteIndex;
        const latLngs = r.coordinates.map(
          (c) => [c.lat, c.lng] as [number, number],
        );

        if (isSelected) {
          L.polyline(latLngs, {
            color: "#ffffff",
            weight: 8,
            opacity: 0.9,
            lineCap: "round",
            lineJoin: "round",
            interactive: false,
          }).addTo(layer);
          L.polyline(latLngs, {
            color: "#c94c4c",
            weight: 4.5,
            opacity: 0.98,
            lineCap: "round",
            lineJoin: "round",
            interactive: false,
          }).addTo(layer);
        } else {
          L.polyline(latLngs, {
            color: "#d8a7a3",
            weight: 4,
            opacity: 0.55,
            lineCap: "round",
            lineJoin: "round",
            interactive: false,
          }).addTo(layer);
        }

        const anchorRatio = isSelected ? 0.62 : 0.42 + (index % 2) * 0.14;
        const midIdx = Math.min(
          latLngs.length - 1,
          Math.max(0, Math.floor(latLngs.length * anchorRatio)),
        );
        const mid = latLngs[midIdx];
        if (mid) {
          const badgeEl = createBadgeElement(
            r,
            isSelected,
            selectRouteRef.current
              ? () => selectRouteRef.current?.(index)
              : undefined,
          );
          L.marker(mid, {
            zIndexOffset: isSelected ? 400 : 200,
            icon: L.divIcon({
              className: "route-badge-icon",
              html: badgeEl,
              iconSize: [0, 0],
              iconAnchor: [0, 0],
            }),
          }).addTo(layer);
        }
      }

      const key = `${focusKey ?? ""}:${routes[0]?.id ?? ""}:${routes[0]?.coordinates.length ?? 0}`;
      if (focusKey && lastFittedKey.current !== focusKey) {
        lastFittedKey.current = focusKey;
        fitMap(false);
      } else if (!focusKey && lastFittedKey.current !== key) {
        lastFittedKey.current = key;
        fitMap(false);
      }
      return;
    }

    if (line && line.length > 1) {
      fallbackLine.current = L.polyline(line, {
        color: "#c94c4c",
        weight: 3,
        interactive: false,
      }).addTo(instance);
    }
  }, [routes, selectedRouteIndex, line, focusKey, fitMap]);

  const activeRoute = routes?.[selectedRouteIndex] ?? routes?.[0];
  const canFit =
    (activeRoute && activeRoute.coordinates.length > 1) || markers.length > 1;

  return (
    <div className="map-stage">
      <div className="map" ref={node} aria-label="Live map" />
      <div className="map-overlay-controls">
        {(userLocation || onLocate) && (
          <button
            type="button"
            className="map-action-btn"
            onClick={() => {
              if (userLocation && map.current) {
                map.current.setView(
                  [userLocation.lat, userLocation.lng],
                  Math.max(map.current.getZoom(), 15),
                );
              } else {
                onLocate?.();
              }
            }}
          >
            My location
          </button>
        )}
        {canFit && (
          <button
            type="button"
            className="map-action-btn"
            onClick={() => fitMap(true)}
          >
            Fit route
          </button>
        )}
      </div>
    </div>
  );
}
