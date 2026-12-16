import { useCallback, useEffect, useRef, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AmbulanceIcon as Ambulance } from "@phosphor-icons/react/dist/csr/Ambulance";
import { CrosshairIcon as Crosshair } from "@phosphor-icons/react/dist/csr/Crosshair";
import { MapPinIcon as MapPin } from "@phosphor-icons/react/dist/csr/MapPin";
import { MinusIcon as Minus } from "@phosphor-icons/react/dist/csr/Minus";
import { NavigationArrowIcon as NavigationArrow } from "@phosphor-icons/react/dist/csr/NavigationArrow";
import { PathIcon as Path } from "@phosphor-icons/react/dist/csr/Path";
import { PlusIcon as Plus } from "@phosphor-icons/react/dist/csr/Plus";
import { SirenIcon as Siren } from "@phosphor-icons/react/dist/csr/Siren";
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

type PhosphorIcon = ComponentType<{
  size?: number;
  weight?: "regular" | "fill";
  color?: string;
  "aria-hidden"?: boolean | "true";
}>;

/** Render a Phosphor icon into a Leaflet divIcon element (regular, 16px). */
function phosphorElement(Icon: PhosphorIcon, className: string, background?: string) {
  const el = document.createElement("span");
  el.className = className;
  if (background) el.style.background = background;
  const root = createRoot(el);
  root.render(<Icon size={16} weight="regular" color="#fff" aria-hidden="true" />);
  return { el, root };
}

const markerIcon: Record<Marker["style"], PhosphorIcon> = {
  unit: Ambulance,
  offline: Ambulance,
  reserved: Ambulance,
  incident: Siren,
  pin: MapPin,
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
    new Map<string, { marker: L.Marker; root: Root; style: Marker["style"]; animation?: number }>(),
  );
  const routeLayer = useRef<L.LayerGroup | null>(null);
  const userMarker = useRef<L.Marker | null>(null);
  const userRoot = useRef<Root | null>(null);
  const fallbackLine = useRef<L.Polyline | null>(null);
  const centeredOnUser = useRef(false);
  const lastFittedKey = useRef<string>("");
  const select = useRef(pick);
  select.current = pick;
  const selectRouteRef = useRef(onSelectRoute);
  selectRouteRef.current = onSelectRoute;

  useEffect(() => {
    if (!node.current) return;
    const instance = L.map(node.current, {
      zoomControl: false,
      attributionControl: true,
      dragging: true,
      touchZoom: true,
      scrollWheelZoom: true,
      doubleClickZoom: true,
      boxZoom: false,
      keyboard: true,
      inertia: true,
      worldCopyJump: true,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 90,
      tapTolerance: 15,
    }).setView(lagos, 13);
    instance.attributionControl.setPrefix(false);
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
      for (const entry of active.values()) {
        if (entry.animation) cancelAnimationFrame(entry.animation);
        entry.root.unmount();
      }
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
    const { el: dot, root: dotRoot } = phosphorElement(
      NavigationArrow,
      "user-loc-dot",
    );
    wrap.append(label, dot);
    userRoot.current?.unmount();
    userRoot.current = dotRoot;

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
        entry.root.unmount();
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
        const { el, root } = phosphorElement(
          markerIcon[row.style],
          `map-marker${row.style === "incident" || row.style === "pin" ? " map-marker-lg" : ""}`,
          color,
        );
        const marker = L.marker(row, {
          icon: L.divIcon({
            className: "map-marker-icon",
            html: el,
            iconSize: [30, 30],
            iconAnchor: [15, 15],
          }),
        })
          .addTo(instance)
          .bindTooltip(label);
        points.current.set(row.id, { marker, root, style: row.style });
        continue;
      }
      if (current.style !== row.style) {
        const { el, root } = phosphorElement(
          markerIcon[row.style],
          `map-marker${row.style === "incident" || row.style === "pin" ? " map-marker-lg" : ""}`,
          color,
        );
        current.root.unmount();
        current.root = root;
        current.style = row.style;
        current.marker.setIcon(
          L.divIcon({
            className: "map-marker-icon",
            html: el,
            iconSize: [30, 30],
            iconAnchor: [15, 15],
          }),
        );
      }
      current.marker.setTooltipContent(label);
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
            className: "route-line-draw",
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
            <Crosshair aria-hidden="true" /> My location
          </button>
        )}
        {canFit && (
          <button
            type="button"
            className="map-action-btn"
            onClick={() => fitMap(true)}
          >
            <Path aria-hidden="true" /> Fit route
          </button>
        )}
      </div>
      <span className="map-zoom-controls">
        <button
          type="button"
          className="map-action-btn map-zoom-btn"
          aria-label="Zoom in"
          onClick={() => map.current?.zoomIn()}
        >
          <Plus aria-hidden="true" />
        </button>
        <button
          type="button"
          className="map-action-btn map-zoom-btn"
          aria-label="Zoom out"
          onClick={() => map.current?.zoomOut()}
        >
          <Minus aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}
