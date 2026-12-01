export interface ScoreInput {
  distanceM: number;
  locationAgeS: number;
  idleMinutes: number;
  capabilities: readonly string[];
}
export function scoreCandidate(
  unit: ScoreInput,
  preferred: readonly string[],
  radius: number,
  severity: number,
) {
  const D = 1 - Math.min(unit.distanceM / radius, 1);
  const C = preferred.length
    ? preferred.filter((cap) => unit.capabilities.includes(cap)).length /
      preferred.length
    : 0;
  const F = 1 - Math.min(unit.locationAgeS / 30, 1);
  const L = Math.min(unit.idleMinutes / 30, 1);
  const weights =
    severity === 3
      ? { D: 0.75, C: 0.2, F: 0.05, L: 0 }
      : { D: 0.6, C: 0.25, F: 0.1, L: 0.05 };
  const breakdown = { D, C, F, L, weights };
  return {
    score:
      100 * (weights.D * D + weights.C * C + weights.F * F + weights.L * L),
    breakdown,
  };
}
