export const refreshCookieName = "edltp_refresh";
// The browser reaches auth through the same-origin /api proxy, so the
// refresh cookie is only ever sent back to the auth endpoints.
const refreshCookiePath = "/api/auth";

type Headers = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export function wantsCookieSession(headers: Headers) {
  return first(headers["x-edltp-session"]) === "cookie";
}

export function refreshCookieValue(headers: Headers) {
  const header = first(headers.cookie);
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === refreshCookieName) {
      const value = rest.join("=");
      return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
    }
  }
  return undefined;
}

export function isSecureRequest(headers: Headers, protocol?: string) {
  const forwarded = first(headers["x-forwarded-proto"])
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  return forwarded === "https" || protocol === "https";
}

function build(value: string, maxAge: number, secure: boolean) {
  return [
    `${refreshCookieName}=${value}`,
    `Path=${refreshCookiePath}`,
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export const refreshCookie = (
  token: string,
  maxAgeSeconds: number,
  secure: boolean,
) => build(token, maxAgeSeconds, secure);

export const clearedRefreshCookie = (secure: boolean) => build("", 0, secure);

/**
 * CSRF guard for cookie-authenticated auth calls: SameSite=Lax already keeps
 * the cookie off cross-site POSTs; when the browser sends Origin/Referer we
 * additionally require it to match the Host the request was made to.
 */
export function isSameOrigin(headers: Headers) {
  const source = first(headers.origin) ?? first(headers.referer);
  if (!source) return true;
  const host = first(headers.host);
  if (!host) return false;
  try {
    return new URL(source).host === host;
  } catch {
    return false;
  }
}
