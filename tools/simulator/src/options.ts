import { parseArgs } from "node:util";
import { z } from "zod";

const box = z.object({
  south: z.number(),
  west: z.number(),
  north: z.number(),
  east: z.number(),
});
const cities = {
  lagos: { south: 6.44, west: 3.38, north: 6.47, east: 3.42 },
  london: { south: 51.5, west: -0.15, north: 51.53, east: -0.1 },
  nairobi: { south: -1.3, west: 36.8, north: -1.27, east: 36.85 },
} satisfies Record<string, z.infer<typeof box>>;
export const settings = z.object({
  responders: z.coerce.number().int().min(1).max(1000).default(200),
  incidents: z.coerce.number().int().min(1).max(300).default(50),
  seed: z.coerce.number().int().min(0).max(2147483647).default(1),
  city: z.enum(["lagos", "london", "nairobi"]).default("lagos"),
  speed: z
    .string()
    .regex(/^\d+(?:\.\d+)?x$/)
    .default("1x")
    .transform((value) => Number(value.slice(0, -1)))
    .pipe(z.number().min(0.25).max(12)),
  burst: z.boolean().default(false),
  chaos: z
    .enum(["on", "off"])
    .default("off")
    .transform((value) => value === "on"),
  bounds: z
    .string()
    .optional()
    .transform((value) =>
      value
        ? box.parse(
            Object.fromEntries(
              ["south", "west", "north", "east"].map((key, index) => [
                key,
                Number(value.split(",")[index]),
              ]),
            ),
          )
        : undefined,
    )
    .refine(
      (value) =>
        !value ||
        (value.south < value.north &&
          value.west < value.east &&
          value.south >= -85 &&
          value.north <= 85 &&
          value.west >= -180 &&
          value.east <= 180),
    ),
});
export function parseOptions(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      responders: { type: "string" },
      incidents: { type: "string" },
      seed: { type: "string" },
      city: { type: "string" },
      speed: { type: "string" },
      burst: { type: "boolean" },
      chaos: { type: "string" },
      bounds: { type: "string" },
    },
  });
  return settings.parse(values);
}
export type Options = z.output<typeof settings>;
export const boundingBox = (options: Options) =>
  options.bounds ?? cities[options.city];

export function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let next = Math.imul(state ^ (state >>> 15), state | 1);
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61);
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
}
