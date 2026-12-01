import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const key = (secret: string) => createHash("sha256").update(secret).digest();
const signature = (secret: string, value: string) =>
  createHmac("sha256", secret).update(value).digest("base64url");
export function safeMatch(a: string, b: string) {
  const lhs = Buffer.from(a),
    rhs = Buffer.from(b);
  return lhs.length === rhs.length && timingSafeEqual(lhs, rhs);
}
export function createSmsToken(secret: string) {
  const raw = randomBytes(32).toString("base64url");
  return { token: `${raw}.${signature(secret, raw)}`, hash: sha256(raw) };
}
export function smsTokenHash(token: string, secret: string) {
  const parts = /^([a-zA-Z0-9_-]{43})\.([a-zA-Z0-9_-]{43})$/.exec(token);
  const raw = parts?.[1],
    signed = parts?.[2];
  return raw && signed && safeMatch(signature(secret, raw), signed)
    ? sha256(raw)
    : null;
}
export function encryptSms(body: string, secret: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  return Buffer.concat([
    iv,
    cipher.update(body, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}
export function decryptSms(body: string, secret: string) {
  const data = Buffer.from(body, "base64url");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key(secret),
    data.subarray(0, 12),
  );
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([
    decipher.update(data.subarray(12, -16)),
    decipher.final(),
  ]).toString("utf8");
}
export const smsRequestSignature = (secret: string, id: string) =>
  signature(secret, `internal-send:${id}`);
