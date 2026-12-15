import { describe, expect, it } from "vitest";
import {
  NIGERIA_LGA_COUNT,
  NIGERIA_STATES,
  NIGERIA_STATE_COUNT,
  isValidArea,
} from "../packages/shared/src/nigeria.js";
import { hospitalsForState } from "../packages/shared/src/hospitals.js";

describe("Nigeria coverage", () => {
  it("covers all 36 states + FCT and 774 LGAs", () => {
    expect(NIGERIA_STATE_COUNT).toBe(37);
    expect(NIGERIA_LGA_COUNT).toBe(774);
    expect(NIGERIA_STATES.map((s) => s.name)).toContain("FCT Abuja");
    expect(NIGERIA_STATES.find((s) => s.id === "lagos")?.lgas).toHaveLength(20);
    expect(NIGERIA_STATES.find((s) => s.id === "kano")?.lgas).toHaveLength(44);
    expect(NIGERIA_STATES.find((s) => s.id === "fct-abuja")?.lgas).toHaveLength(6);
  });

  it("has unique states and LGAs within each state", () => {
    expect(new Set(NIGERIA_STATES.map((s) => s.id)).size).toBe(37);
    for (const state of NIGERIA_STATES) {
      expect(new Set(state.lgas).size, state.name).toBe(state.lgas.length);
      expect(state.capital.length, state.name).toBeGreaterThan(0);
    }
  });

  it("validates state/LGA pairs", () => {
    expect(isValidArea("lagos", "Ikeja")).toBe(true);
    expect(isValidArea("fct-abuja", "Municipal Area Council")).toBe(true);
    expect(isValidArea("lagos", "Municipal Area Council")).toBe(false);
    expect(isValidArea("nope", "Ikeja")).toBe(false);
  });

  it("seeds hospitals for every state", () => {
    for (const state of NIGERIA_STATES) {
      expect(hospitalsForState(state.id).length, state.name).toBeGreaterThan(0);
    }
    expect(hospitalsForState("lagos").some((h) => !h.demo)).toBe(true);
  });
});
