import { z } from "zod";

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface SearchResult {
  label: string;
  shortLabel: string;
  lat: number;
  lng: number;
}

export interface ReverseResult {
  address: string;
  shortAddress: string;
}

export interface RouteStep {
  instruction: string;
  road: string;
  distanceMeters: number;
  durationSeconds: number;
  lat: number;
  lng: number;
}

export interface RoadRoute {
  id: string;
  summary: string;
  distanceMeters: number;
  durationSeconds: number;
  coordinates: GeoPoint[];
  steps: RouteStep[];
}

const USER_AGENT = "RescueDispatch/1.0";

const searchCache = new Map<string, { at: number; items: SearchResult[] }>();
const reverseCache = new Map<string, { at: number; value: ReverseResult }>();
const reverseInflight = new Map<string, Promise<ReverseResult>>();
const routeCache = new Map<string, { at: number; routes: RoadRoute[] }>();
const routeInflight = new Map<string, Promise<RoadRoute[]>>();

// Polite sequential queue for Nominatim fallback (max 1 req/s)
let nominatimQueue = Promise.resolve();
let lastNominatimAt = 0;

function runNominatim<T>(fn: () => Promise<T>): Promise<T> {
  const next = nominatimQueue.then(async () => {
    const wait = Math.max(0, 1050 - (Date.now() - lastNominatimAt));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastNominatimAt = Date.now();
    return fn();
  });
  nominatimQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

const photonFeature = z.object({
  geometry: z.object({
    coordinates: z.tuple([z.number(), z.number()]),
  }),
  properties: z
    .object({
      name: z.string().optional(),
      housenumber: z.string().optional(),
      street: z.string().optional(),
      locality: z.string().optional(),
      district: z.string().optional(),
      city: z.string().optional(),
      county: z.string().optional(),
      state: z.string().optional(),
    })
    .passthrough(),
});

const photonCollection = z.object({
  features: z.array(photonFeature).default([]),
});

const nominatimAddress = z
  .object({
    house_number: z.string().optional(),
    road: z.string().optional(),
    pedestrian: z.string().optional(),
    neighbourhood: z.string().optional(),
    suburb: z.string().optional(),
    quarter: z.string().optional(),
    city_district: z.string().optional(),
    city: z.string().optional(),
    town: z.string().optional(),
    village: z.string().optional(),
    state: z.string().optional(),
    amenity: z.string().optional(),
    shop: z.string().optional(),
    building: z.string().optional(),
  })
  .passthrough();

const nominatimSearchRow = z.object({
  lat: z.coerce.number(),
  lon: z.coerce.number(),
  display_name: z.string(),
  name: z.string().optional(),
  address: nominatimAddress.optional(),
});

const nominatimReverseRow = z.object({
  display_name: z.string().optional(),
  name: z.string().optional(),
  address: nominatimAddress.optional(),
});

const osrmStep = z.object({
  distance: z.number(),
  duration: z.number(),
  name: z.string().default(""),
  maneuver: z.object({
    type: z.string(),
    modifier: z.string().optional(),
    exit: z.number().optional(),
    location: z.tuple([z.number(), z.number()]),
  }),
});

const osrmResponse = z.object({
  code: z.string(),
  routes: z
    .array(
      z.object({
        distance: z.number(),
        duration: z.number(),
        geometry: z.object({
          coordinates: z.array(z.tuple([z.number(), z.number()])),
        }),
        legs: z.array(
          z.object({
            summary: z.string().default(""),
            steps: z.array(osrmStep).default([]),
          }),
        ),
      }),
    )
    .default([]),
});

function dedupeParts(parts: (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const raw of parts) {
    const part = raw?.trim();
    if (!part) continue;
    if (!out.some((p) => p.toLowerCase() === part.toLowerCase())) {
      out.push(part);
    }
  }
  return out;
}

function formatPhotonProps(
  p: z.infer<typeof photonFeature>["properties"],
): ReverseResult {
  const street = [p.housenumber, p.street].filter(Boolean).join(" ");
  const parts = dedupeParts([
    p.name,
    street,
    p.locality ?? p.district,
    p.city ?? p.county,
    p.state,
  ]);
  const full = parts.join(", ") || "Pinned street location";
  const shortParts = dedupeParts([
    p.name || street,
    street !== p.name ? street : undefined,
    p.locality ?? p.district ?? p.city ?? p.county,
  ]).slice(0, 2);
  return {
    address: full,
    shortAddress: shortParts.join(", ") || full,
  };
}

function formatAddressParts(
  addr: z.infer<typeof nominatimAddress> | undefined,
  fallback?: string,
  name?: string,
): ReverseResult {
  if (!addr) {
    const cleaned = (fallback ?? "Selected location")
      .split(",")
      .slice(0, 3)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(", ");
    return {
      address: cleaned || "Selected location",
      shortAddress: cleaned || "Selected location",
    };
  }
  const street = [addr.house_number, addr.road ?? addr.pedestrian]
    .filter(Boolean)
    .join(" ");
  const place = name || addr.amenity || addr.shop || addr.building || "";
  const area = addr.neighbourhood ?? addr.suburb ?? addr.quarter ?? "";
  const city = addr.city ?? addr.town ?? addr.village ?? addr.city_district ?? "";
  const parts = dedupeParts([place, street, area, city, addr.state]);
  const full = parts.join(", ") || fallback || "Selected location";
  const shortParts = parts.slice(0, 2);
  return {
    address: full,
    shortAddress: shortParts.join(", ") || full,
  };
}

function formatStepInstruction(step: z.infer<typeof osrmStep>): string {
  const { type, modifier, exit } = step.maneuver;
  const road = step.name.trim();
  const onto = road ? ` onto ${road}` : "";
  const on = road ? ` on ${road}` : "";
  const dir = modifier ? ` ${modifier}` : "";

  switch (type) {
    case "depart":
      return `Head${dir || " forward"}${on}`;
    case "arrive":
      return "Arrive at requester location";
    case "turn":
    case "end of road":
      return `Turn${dir || ""}${onto}`;
    case "new name":
    case "continue":
      return `Continue${dir}${onto}`;
    case "merge":
      return `Merge${dir}${onto}`;
    case "on ramp":
    case "off ramp":
      return `Take ramp${dir}${onto}`;
    case "fork":
      return `Keep${dir}${onto}`;
    case "roundabout":
    case "rotary":
      return `Take exit ${exit ?? 1} at roundabout${onto}`;
    case "exit roundabout":
    case "exit rotary":
      return `Exit roundabout${onto}`;
    default:
      return road ? `Follow ${road}` : "Continue along route";
  }
}

function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sLat = Math.sin(dLat / 2);
  const sLng = Math.sin(dLng / 2);
  const h =
    sLat * sLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sLng * sLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

export async function searchPlaces(
  query: string,
  bias?: GeoPoint,
): Promise<SearchResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const cacheKey = `${trimmed.toLowerCase()}:${bias ? `${bias.lat.toFixed(1)},${bias.lng.toFixed(1)}` : ""}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.items;

  try {
    const photonUrl = new URL("https://photon.komoot.io/api/");
    photonUrl.searchParams.set("q", trimmed);
    photonUrl.searchParams.set("limit", "6");
    if (bias) {
      photonUrl.searchParams.set("lat", String(bias.lat));
      photonUrl.searchParams.set("lon", String(bias.lng));
    }
    const res = await fetch(photonUrl, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const parsed = photonCollection.safeParse(await res.json());
      if (parsed.success && parsed.data.features.length > 0) {
        const items: SearchResult[] = parsed.data.features.map((f) => {
          const formatted = formatPhotonProps(f.properties);
          return {
            label: formatted.address,
            shortLabel: formatted.shortAddress,
            lat: f.geometry.coordinates[1],
            lng: f.geometry.coordinates[0],
          };
        });
        if (searchCache.size > 400) searchCache.clear();
        searchCache.set(cacheKey, { at: Date.now(), items });
        return items;
      }
    }
  } catch {
    // Fall back to Nominatim
  }

  try {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("addressdetails", "1");
    url.searchParams.set("limit", "6");
    url.searchParams.set("q", trimmed);
    if (bias) {
      const d = 0.45;
      url.searchParams.set(
        "viewbox",
        `${bias.lng - d},${bias.lat + d},${bias.lng + d},${bias.lat - d}`,
      );
    }
    const items = await runNominatim(async () => {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return [] as SearchResult[];
      const parsed = z.array(nominatimSearchRow).safeParse(await res.json());
      if (!parsed.success) return [] as SearchResult[];
      return parsed.data.map((row) => {
        const formatted = formatAddressParts(
          row.address,
          row.display_name,
          row.name,
        );
        return {
          label: formatted.address,
          shortLabel: formatted.shortAddress,
          lat: row.lat,
          lng: row.lon,
        };
      });
    });
    if (items.length > 0) {
      if (searchCache.size > 400) searchCache.clear();
      searchCache.set(cacheKey, { at: Date.now(), items });
    }
    return items;
  } catch {
    return [];
  }
}

export async function reverseGeocode(
  lat: number,
  lng: number,
): Promise<ReverseResult> {
  const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cached = reverseCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 15 * 60_000) return cached.value;

  const inflight = reverseInflight.get(cacheKey);
  if (inflight) return inflight;

  const work = (async (): Promise<ReverseResult> => {
    try {
      const photonUrl = new URL("https://photon.komoot.io/reverse");
      photonUrl.searchParams.set("lat", String(lat));
      photonUrl.searchParams.set("lon", String(lng));
      const res = await fetch(photonUrl, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const parsed = photonCollection.safeParse(await res.json());
        const first = parsed.success ? parsed.data.features[0] : undefined;
        if (first) {
          const value = formatPhotonProps(first.properties);
          if (reverseCache.size > 600) reverseCache.clear();
          reverseCache.set(cacheKey, { at: Date.now(), value });
          return value;
        }
      }
    } catch {
      // Fall back to Nominatim
    }

    try {
      const url = new URL("https://nominatim.openstreetmap.org/reverse");
      url.searchParams.set("format", "jsonv2");
      url.searchParams.set("zoom", "17");
      url.searchParams.set("lat", String(lat));
      url.searchParams.set("lon", String(lng));
      const value = await runNominatim(async () => {
        const res = await fetch(url, {
          headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) {
          return {
            address: "Pinned street location",
            shortAddress: "Pinned location",
          };
        }
        const parsed = nominatimReverseRow.safeParse(await res.json());
        if (!parsed.success) {
          return {
            address: "Pinned street location",
            shortAddress: "Pinned location",
          };
        }
        return formatAddressParts(
          parsed.data.address,
          parsed.data.display_name,
          parsed.data.name,
        );
      });
      if (value.address !== "Pinned street location") {
        if (reverseCache.size > 600) reverseCache.clear();
        reverseCache.set(cacheKey, { at: Date.now(), value });
      }
      return value;
    } catch {
      return {
        address: "Pinned street location",
        shortAddress: "Pinned location",
      };
    }
  })().finally(() => {
    reverseInflight.delete(cacheKey);
  });

  reverseInflight.set(cacheKey, work);
  return work;
}

export async function computeRoadRoutes(
  from: GeoPoint,
  to: GeoPoint,
): Promise<RoadRoute[]> {
  const cacheKey = `${from.lat.toFixed(4)},${from.lng.toFixed(4)}->${to.lat.toFixed(4)},${to.lng.toFixed(4)}`;
  const cached = routeCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 30_000) return cached.routes;

  const inflight = routeInflight.get(cacheKey);
  if (inflight) return inflight;

  const work = (async (): Promise<RoadRoute[]> => {
    const url =
      `https://router.project-osrm.org/route/v1/driving/` +
      `${from.lng},${from.lat};${to.lng},${to.lat}` +
      `?overview=full&geometries=geojson&alternatives=true&steps=true`;

    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const parsed = osrmResponse.safeParse(await res.json());
        if (parsed.success && parsed.data.code === "Ok" && parsed.data.routes.length) {
          const routes: RoadRoute[] = parsed.data.routes.map((route, index) => {
            const steps: RouteStep[] = route.legs.flatMap((leg) =>
              leg.steps.map((step) => ({
                instruction: formatStepInstruction(step),
                road: step.name.trim(),
                distanceMeters: step.distance,
                durationSeconds: step.duration,
                lng: step.maneuver.location[0],
                lat: step.maneuver.location[1],
              })),
            );
            const summary =
              route.legs
                .map((l) => l.summary)
                .filter(Boolean)
                .join(" · ") || `Route ${index + 1}`;
            return {
              id: `route-${index}`,
              summary,
              distanceMeters: route.distance,
              durationSeconds: route.duration,
              coordinates: route.geometry.coordinates.map(([lng, lat]) => ({
                lat,
                lng,
              })),
              steps,
            };
          });
          const first = routes[0]?.coordinates[0];
          const last = routes[0]?.coordinates.at(-1);
          if (
            !first ||
            !last ||
            haversineMeters(from, first) > 2_000 ||
            haversineMeters(to, last) > 2_000
          ) {
            throw new Error("Route endpoints snapped too far from request");
          }
          if (routeCache.size > 300) routeCache.clear();
          routeCache.set(cacheKey, { at: Date.now(), routes });
          return routes;
        }
      }
    } catch {
      // Fall through to direct fallback route
    }

    const dist = haversineMeters(from, to);
    return [
      {
        id: "route-direct",
        summary: "Direct corridor",
        distanceMeters: dist,
        durationSeconds: Math.max(60, dist / 11),
        coordinates: [from, to],
        steps: [
          {
            instruction: "Head toward requester location",
            road: "",
            distanceMeters: dist,
            durationSeconds: Math.max(60, dist / 11),
            lat: from.lat,
            lng: from.lng,
          },
          {
            instruction: "Arrive at requester location",
            road: "",
            distanceMeters: 0,
            durationSeconds: 0,
            lat: to.lat,
            lng: to.lng,
          },
        ],
      },
    ];
  })().finally(() => {
    routeInflight.delete(cacheKey);
  });

  routeInflight.set(cacheKey, work);
  return work;
}

const tileCache = new Map<string, { at: number; data: Uint8Array; type: string }>();
const tileInflight = new Map<
  string,
  Promise<{ data: Uint8Array; type: string } | null>
>();

export async function fetchMapTile(
  z: number,
  x: number,
  y: number,
): Promise<{ data: Uint8Array; type: string } | null> {
  const max = 1 << z;
  if (z < 0 || z > 19 || x < 0 || y < 0 || x >= max || y >= max) return null;

  const key = `${z}/${x}/${y}`;
  const cached = tileCache.get(key);
  if (cached && Date.now() - cached.at < 30 * 60_000) {
    return { data: cached.data, type: cached.type };
  }

  const inflight = tileInflight.get(key);
  if (inflight) return inflight;

  const urls = [
    `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
    `https://a.tile.openstreetmap.fr/osmfr/${z}/${x}/${y}.png`,
  ];

  const work = (async () => {
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "RescueDispatch/1.0 (+https://dispatch.local)",
            Accept: "image/png,image/*;q=0.8,*/*;q=0.5",
          },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) continue;
        const type = res.headers.get("content-type") ?? "image/png";
        if (!type.startsWith("image/")) continue;
        const data = new Uint8Array(await res.arrayBuffer());
        if (data.byteLength === 0) continue;
        if (tileCache.size > 400) {
          const oldest = tileCache.keys().next().value;
          if (oldest) tileCache.delete(oldest);
        }
        tileCache.set(key, { at: Date.now(), data, type });
        return { data, type };
      } catch {
        // Try next tile upstream
      }
    }
    return null;
  })().finally(() => {
    tileInflight.delete(key);
  });

  tileInflight.set(key, work);
  return work;
}

