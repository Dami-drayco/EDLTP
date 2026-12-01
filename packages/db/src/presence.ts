import type { Pool } from "pg";
import type { Redis } from "ioredis";
import {
  locationFrame,
  type LocationFrame,
} from "../../shared/src/location.js";
import { z } from "zod";

const pendingKey = "responder:positions:pending";
const sequences = "responder:positions:sequence";
const geo = "responder:geo";
const pendingFrame = z.object({
  position: locationFrame,
  recordedAt: z.string().regex(/^\d+$/),
});
const write = `
local previous=redis.call('HGET',KEYS[1],ARGV[1])
if previous and tonumber(previous)>=tonumber(ARGV[2]) then return 0 end
redis.call('GEOADD',KEYS[3],ARGV[3],ARGV[4],ARGV[1])
redis.call('HSET',KEYS[1],ARGV[1],ARGV[2])
local stamp=redis.call('TIME')
local micros=tonumber(stamp[1])*1000000+tonumber(stamp[2])
local clock=tonumber(redis.call('GET',KEYS[4]) or '0')
local recorded=string.format('%.0f',math.max(micros,clock+1))
redis.call('SET',KEYS[4],recorded)
redis.call('HSET',KEYS[2],ARGV[1],cjson.encode({position=cjson.decode(ARGV[5]),recordedAt=recorded}))
return 1`;
const acknowledge = `
if redis.call('HGET',KEYS[1],ARGV[1])==ARGV[2] then return redis.call('HDEL',KEYS[1],ARGV[1]) end
return 0`;

export function presenceStore(pool: Pool, redis: Redis, ttl: number) {
  async function heartbeat(id: string) {
    await pool.query(
      "UPDATE responders SET last_seen_at=clock_timestamp(), conn_state='connected' WHERE id=$1",
      [id],
    );
    await redis.set(`presence:${id}`, "1", "EX", ttl);
  }
  return {
    heartbeat,
    async location(id: string, frame: LocationFrame) {
      const result = await redis.eval(
        write,
        4,
        sequences,
        pendingKey,
        geo,
        "responder:positions:clock",
        id,
        frame.locSeq,
        frame.lng,
        frame.lat,
        JSON.stringify(frame),
      );
      await heartbeat(id);
      return result === 1;
    },
    async flush() {
      const fields = Object.entries(await redis.hgetall(pendingKey));
      if (!fields.length) return;
      const updates = fields.map(([id, raw]) => ({
        id,
        ...pendingFrame.parse(JSON.parse(raw)),
      }));
      await pool.query(
        `
        UPDATE responders AS r
        SET location=ST_MakePoint(input.lng,input.lat)::geography,location_updated_at=to_timestamp(input."recordedAt"/1000000.0)
        FROM jsonb_to_recordset($1) AS input(id uuid, lat float8, lng float8, "recordedAt" numeric)
        WHERE r.id=input.id AND (r.location_updated_at IS NULL OR r.location_updated_at < to_timestamp(input."recordedAt"/1000000.0))`,
        [
          JSON.stringify(
            updates.map(({ id, position, recordedAt }) => ({
              id,
              lat: position.lat,
              lng: position.lng,
              recordedAt,
            })),
          ),
        ],
      );
      const pipeline = redis.pipeline();
      for (const [id, raw] of fields)
        pipeline.eval(acknowledge, 1, pendingKey, id, raw);
      const replies = await pipeline.exec();
      const error = replies?.find(([err]) => err)?.[0];
      if (error) throw error;
    },
  };
}
