/** Require the EVERIE site's Origin for cookie-authenticated AR mutations.
 * The cookie remains HttpOnly; the browser must not send privileged AR writes
 * from another origin. SITE_URL is the canonical production origin.
 */
export function isTrustedEverieOrigin(origin: string | null, siteUrl: string): boolean {
  if (!origin) return false;
  try {
    const provided = new URL(origin);
    const expected = new URL(siteUrl);
    return provided.origin === expected.origin;
  } catch {
    return false;
  }
}

/**
 * Collect all legitimate origins for the current request context:
 * - Configured SITE_URL / NEXT_PUBLIC_SITE_URL (canonical production)
 * - Request URL origin (direct local or standalone server)
 * - Localhost / 127.0.0.1 equivalents for development
 * - Forwarded proxy origin (Cloudflare Tunnel, Nginx, Vercel reverse proxy)
 */
export function getTrustedOrigins(request: Request): string[] {
  const trusted = new Set<string>();

  const siteUrl = process.env.SITE_URL || process.env.NEXT_PUBLIC_SITE_URL;
  if (siteUrl) {
    try {
      trusted.add(new URL(siteUrl).origin);
    } catch {}
  }

  try {
    const reqUrl = new URL(request.url);
    trusted.add(reqUrl.origin);
    if (reqUrl.hostname === "localhost") {
      trusted.add(`${reqUrl.protocol}//127.0.0.1${reqUrl.port ? `:${reqUrl.port}` : ""}`);
    } else if (reqUrl.hostname === "127.0.0.1") {
      trusted.add(`${reqUrl.protocol}//localhost${reqUrl.port ? `:${reqUrl.port}` : ""}`);
    }
  } catch {}

  const forwardedHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (forwardedHost) {
    const forwardedProto =
      request.headers.get("x-forwarded-proto") ||
      (request.url.startsWith("https") ? "https" : "http");
    try {
      trusted.add(new URL(`${forwardedProto}://${forwardedHost}`).origin);
    } catch {}
  }

  return Array.from(trusted);
}

export function isRequestOriginTrusted(request: Request): boolean {
  let origin = request.headers.get("origin");
  if (!origin) {
    const referer = request.headers.get("referer");
    if (referer) {
      try {
        origin = new URL(referer).origin;
      } catch {}
    }
  }
  if (!origin) return false;

  const trustedOrigins = getTrustedOrigins(request);
  return trustedOrigins.some((candidate) => isTrustedEverieOrigin(origin, candidate));
}

