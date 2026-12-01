import { createHmac, timingSafeEqual } from "node:crypto";

const token = (secret: string, path: string, minute: number) =>
  createHmac("sha256", secret)
    .update(`local-simulation:${path}:${minute}`)
    .digest("hex");
export function signSimulation(secret: string, path: string) {
  return token(secret, path, Math.floor(Date.now() / 60000));
}
export function validSimulation(secret: string, path: string, signed: unknown) {
  if (typeof signed !== "string" || !/^[a-f0-9]{64}$/.test(signed))
    return false;
  const minute = Math.floor(Date.now() / 60000);
  return [minute, minute - 1].some((value) =>
    timingSafeEqual(
      Buffer.from(signed),
      Buffer.from(token(secret, path, value)),
    ),
  );
}
