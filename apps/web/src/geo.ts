import { useCallback, useEffect, useState } from "react";
import { z } from "zod";
import type { Api } from "./api.js";
import type { Point } from "./models.js";

export const searchResultSchema = z.object({
  label: z.string(),
  shortLabel: z.string(),
  lat: z.number(),
  lng: z.number(),
});

export const reverseResultSchema = z.object({
  address: z.string(),
  shortAddress: z.string(),
});

export const routeStepSchema = z.object({
  instruction: z.string(),
  road: z.string(),
  distanceMeters: z.number(),
  durationSeconds: z.number(),
  lat: z.number(),
  lng: z.number(),
});

export const roadRouteSchema = z.object({
  id: z.string(),
  summary: z.string(),
  distanceMeters: z.number(),
  durationSeconds: z.number(),
  coordinates: z.array(z.object({ lat: z.number(), lng: z.number() })),
  steps: z.array(routeStepSchema),
});

export type SearchResult = z.infer<typeof searchResultSchema>;
export type ReverseResult = z.infer<typeof reverseResultSchema>;
export type RouteStep = z.infer<typeof routeStepSchema>;
export type RoadRoute = z.infer<typeof roadRouteSchema>;

export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "—";
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
  const km = meters / 1000;
  return km >= 100 ? `${Math.round(km)} km` : `${km.toFixed(1)} km`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const mins = Math.round(seconds / 60);
  if (mins < 1) return "< 1 min";
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hrs} hr ${rem} min` : `${hrs} hr`;
}

export type LiveLocationStatus =
  | "detecting"
  | "live"
  | "denied"
  | "unavailable";

export function useLiveLocation() {
  const [point, setPoint] = useState<Point | null>(null);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [status, setStatus] = useState<LiveLocationStatus>(() =>
    typeof navigator !== "undefined" && navigator.geolocation
      ? "detecting"
      : "unavailable",
  );

  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setStatus("unavailable");
      return;
    }
    let active = true;
    const onPos = (pos: GeolocationPosition) => {
      if (!active) return;
      setPoint({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      setAccuracy(pos.coords.accuracy);
      setStatus("live");
    };
    const onErr = (err: GeolocationPositionError) => {
      if (!active) return;
      setStatus(err.code === err.PERMISSION_DENIED ? "denied" : "unavailable");
    };
    navigator.geolocation.getCurrentPosition(onPos, onErr, {
      enableHighAccuracy: true,
      maximumAge: 10_000,
      timeout: 10_000,
    });
    const watchId = navigator.geolocation.watchPosition(onPos, onErr, {
      enableHighAccuracy: true,
      maximumAge: 5_000,
      timeout: 15_000,
    });
    return () => {
      active = false;
      navigator.geolocation.clearWatch(watchId);
    };
  }, []);

  const locate = useCallback((onError?: (reason: string) => void) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setStatus("unavailable");
      onError?.("Live location is unavailable in this browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPoint({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setAccuracy(pos.coords.accuracy);
        setStatus("live");
      },
      (err) => {
        const next =
          err.code === err.PERMISSION_DENIED ? "denied" : "unavailable";
        setStatus(next);
        onError?.(
          next === "denied"
            ? "Location permission denied. Allow GPS or search for a street address."
            : "GPS unavailable. Search for an address or pick a point on the map.",
        );
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 },
    );
  }, []);

  return { point, accuracy, status, locate };
}

const addressCache = new Map<string, ReverseResult>();
const addressPending = new Map<string, Promise<ReverseResult>>();

function fetchAddress(api: Api, lat: number, lng: number): Promise<ReverseResult> {
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cached = addressCache.get(key);
  if (cached) return Promise.resolve(cached);
  const inflight = addressPending.get(key);
  if (inflight) return inflight;
  const req = api
    .request(reverseResultSchema, `/geo/reverse?lat=${lat}&lng=${lng}`)
    .then((res) => {
      if (addressCache.size > 500) addressCache.clear();
      addressCache.set(key, res);
      return res;
    })
    .catch(() => ({
      address: "Pinned street location",
      shortAddress: "Pinned location",
    }))
    .finally(() => {
      addressPending.delete(key);
    });
  addressPending.set(key, req);
  return req;
}

export function useAddress(api: Api, point?: Point | null) {
  const key = point ? `${point.lat.toFixed(4)},${point.lng.toFixed(4)}` : "";
  const [result, setResult] = useState<ReverseResult | null>(() =>
    key ? (addressCache.get(key) ?? null) : null,
  );
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!point || !key) {
      setResult(null);
      setLoading(false);
      return;
    }
    const cached = addressCache.get(key);
    if (cached) {
      setResult(cached);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void fetchAddress(api, point.lat, point.lng).then((value) => {
      if (!active) return;
      setResult(value);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [api, key, point?.lat, point?.lng]);

  return {
    address: result?.address ?? (point ? "Resolving street address…" : ""),
    shortAddress: result?.shortAddress ?? (point ? "Locating street…" : ""),
    loading,
  };
}

const routeClientCache = new Map<string, { at: number; routes: RoadRoute[] }>();

export function useRoadRoutes(
  api: Api,
  from?: Point | null,
  to?: Point | null,
) {
  const pairKey =
    from && to
      ? `${from.lat.toFixed(4)},${from.lng.toFixed(4)}->${to.lat.toFixed(4)},${to.lng.toFixed(4)}`
      : "";
  const [routes, setRoutes] = useState<RoadRoute[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!from || !to || !pairKey) {
      setRoutes([]);
      setSelectedIndex(0);
      setLoading(false);
      return;
    }
    const cached = routeClientCache.get(pairKey);
    if (cached && Date.now() - cached.at < 30_000) {
      setRoutes(cached.routes);
      setSelectedIndex((prev) =>
        prev < cached.routes.length ? prev : 0,
      );
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    const params = new URLSearchParams({
      fromLat: String(from.lat),
      fromLng: String(from.lng),
      toLat: String(to.lat),
      toLng: String(to.lng),
    });
    void api
      .request(
        z.object({ routes: z.array(roadRouteSchema) }),
        `/geo/route?${params.toString()}`,
      )
      .then((res) => {
        if (!active) return;
        if (routeClientCache.size > 200) routeClientCache.clear();
        routeClientCache.set(pairKey, { at: Date.now(), routes: res.routes });
        setRoutes(res.routes);
        setSelectedIndex((prev) => (prev < res.routes.length ? prev : 0));
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setRoutes([]);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, pairKey, from?.lat, from?.lng, to?.lat, to?.lng]);

  const selectedRoute = routes[selectedIndex] ?? routes[0];
  return {
    routes,
    selectedIndex,
    setSelectedIndex,
    selectedRoute,
    loading,
  };
}

export async function searchAddresses(
  api: Api,
  query: string,
  bias?: Point | null,
): Promise<SearchResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const params = new URLSearchParams({ q: trimmed });
  if (bias) {
    params.set("lat", String(bias.lat));
    params.set("lng", String(bias.lng));
  }
  const res = await api.request(
    z.object({ results: z.array(searchResultSchema) }),
    `/geo/search?${params.toString()}`,
  );
  return res.results;
}
