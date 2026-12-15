import { hash } from "@node-rs/argon2";
import type { Pool } from "pg";
import type { Role } from "../../shared/src/auth.js";
import { transaction } from "./transaction.js";
import { NIGERIA_STATES } from "../../shared/src/nigeria.js";
import { hospitalsForState } from "../../shared/src/hospitals.js";

const types = [
  ["medical_cardiac", "Cardiac emergency", "ambulance", ["oxygen"], ["als"], 3],
  ["medical_general", "General medical", "ambulance", [], ["oxygen"], 2],
  ["accident_injury", "Injury accident", "ambulance", [], ["als"], 2],
  ["fire_structure", "Structure fire", "fire", ["ladder"], ["rescue"], 3],
  ["fire_small", "Small fire", "fire", [], ["rescue"], 2],
  ["crime_in_progress", "Crime in progress", "police", [], ["patrol"], 3],
  ["crime_report", "Crime report", "police", [], ["patrol"], 1],
] as const;
const counts = {
  admin: 1,
  dispatcher: 2,
  requester: 5,
  responder: 20,
} satisfies Record<Role, number>;
const kinds = ["ambulance", "fire", "police"] as const;
const capabilitySets = {
  ambulance: ["oxygen", "als"],
  fire: ["ladder", "rescue"],
  police: ["patrol"],
} as const;

export async function seed(pool: Pool, demoPassword: string) {
  const passwordHash = await hash(demoPassword);
  await transaction(pool, async (client) => {
    // Nigeria coverage seed: 36 states + FCT, all 774 LGAs, hospitals per state.
    for (const state of NIGERIA_STATES) {
      await client.query(
        `INSERT INTO nigeria_states (id,name,capital,region,lat,lng)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
        [state.id, state.name, state.capital, state.region, state.lat, state.lng],
      );
      for (const lga of state.lgas) {
        await client.query(
          `INSERT INTO nigeria_lgas (state_id,name) VALUES ($1,$2)
           ON CONFLICT (state_id,name) DO NOTHING`,
          [state.id, lga],
        );
      }
      for (const hospital of hospitalsForState(state.id)) {
        await client.query(
          `INSERT INTO hospitals (state_id,name,area,type,is_demo)
           VALUES ($1,$2,$3,$4,$5) ON CONFLICT (state_id,name) DO NOTHING`,
          [state.id, hospital.name, hospital.area, hospital.type, hospital.demo],
        );
      }
    }
    for (const row of types) {
      await client.query(
        `INSERT INTO incident_types
        (code,label,responder_kind,required_capabilities,preferred_capabilities,default_severity)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (code) DO NOTHING`,
        [...row],
      );
    }
    for (const [role, count] of Object.entries(counts)) {
      for (let index = 1; index <= count; index++) {
        const email = `${role}${index}@dispatch.example.test`;
        const user = await client.query<{ id: string }>(
          `INSERT INTO users (email,password_hash,role,display_name) VALUES ($1,$2,$3,$4)
           ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash RETURNING id`,
          [email, passwordHash, role, `Demo ${role} ${index}`],
        );
        const id = user.rows[0]?.id;
        if (role !== "responder" || !id) continue;
        const kind = kinds[(index - 1) % kinds.length] ?? "ambulance";
        const caps = capabilitySets[kind];
        await client.query(
          `INSERT INTO responders (user_id,unit_code,kind,capabilities,location)
          VALUES ($1,$2,$3,$4,ST_SetSRID(ST_MakePoint($5,$6),4326)::geography)
          ON CONFLICT (unit_code) DO NOTHING`,
          [
            id,
            `${kind.toUpperCase()}-${index}`,
            kind,
            index % 4 === 0 ? caps.slice(0, 1) : caps,
            3.39 + index * 0.001,
            6.45 + index * 0.001,
          ],
        );
      }
    }
  });
}
