import type { MiddlewareHandler } from "astro";
import { kv, verifyAdminToken } from "./lib/kv";
import { checkRateLimit, getClientIp, isSameOrigin, safeEqual } from "./lib/security";

function withSecurityHeaders(response: Response, isPrivate = false): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");

  const cspDirectives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "object-src": ["'none'"],
    "frame-ancestors": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'", "https://3ca71f37.sibforms.com"],
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      "'unsafe-eval'",
      "https://cdnjs.cloudflare.com",
      "https://ajax.googleapis.com",
      "https://widget.mondialrelay.com",
      "https://maps.googleapis.com",
      "https://upload-widget.cloudinary.com",
      "https://js.stripe.com",
      "https://*.vercel-scripts.com",
      "https://*.vercel-insights.com",
    ],
    "style-src": [
      "'self'",
      "'unsafe-inline'",
      "https://fonts.googleapis.com",
      "https://cdnjs.cloudflare.com",
    ],
    "font-src": ["'self'", "data:", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com"],
    "img-src": [
      "'self'",
      "data:",
      "blob:",
      "https://res.cloudinary.com",
      "https://flagcdn.com",
      "https://quickchart.io",
      "https://*.google.com",
      "https://*.googleapis.com",
      "https://*.gstatic.com",
      "https://*.stripe.com",
    ],
    "frame-src": [
      "'self'",
      "https://www.google.com",
      "https://www.google.fr",
      "https://maps.google.fr",
      "https://upload-widget.cloudinary.com",
      "https://js.stripe.com",
    ],
    "connect-src": [
      "'self'",
      "https://api.cloudinary.com",
      "https://res.cloudinary.com",
      "https://*.vercel-insights.com",
      "https://vitals.vercel-insights.com",
      "https://*.vercel-analytics.com",
      "https://api.stripe.com",
      "https://cdnjs.cloudflare.com",
    ],
    "upgrade-insecure-requests": [],
  };

  const cspString = Object.entries(cspDirectives)
    .map(([key, values]) => (values.length ? `${key} ${values.join(" ")}` : key))
    .join("; ");
  headers.set("Content-Security-Policy", cspString);

  if (isPrivate) {
    headers.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
    headers.set("Pragma", "no-cache");
    headers.set("Vary", "Authorization");
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isProtectedAdminPath(rawPathname: string): boolean {
  const path = rawPathname.replace(/\/+/g, "/").toLowerCase();
  return (
    path === "/dashboard-48" ||
    path.startsWith("/dashboard-48/") ||
    path.startsWith("/api/admin-") ||
    path === "/api/gestion-produits" ||
    path.startsWith("/api/gestion-produits/")
  );
}

export const onRequest: MiddlewareHandler = async (context, next) => {
  const normalizedPath = context.url.pathname.replace(/\/+/g, "/").toLowerCase();
  const isProtectedPath = isProtectedAdminPath(normalizedPath);

  if (isProtectedPath) {
    const userIP = getClientIp(context.request, context.clientAddress);

    // Autoriser les appels programmatiques Bearer ADMIN_TOKEN uniquement sur /api/gestion-produits
    if (
      (normalizedPath === "/api/gestion-produits" || normalizedPath.startsWith("/api/gestion-produits/")) &&
      verifyAdminToken(context.request)
    ) {
      return withSecurityHeaders(await next(), true);
    }

    // Protection CSRF stricte sur les requêtes mutantes du dashboard / API admin
    const method = context.request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      if (!isSameOrigin(context.request, context.url)) {
        return withSecurityHeaders(
          new Response("Requête interdite : Origine non autorisée.", { status: 403 }),
          true
        );
      }
    }

    try {
      const USER_OK = import.meta.env.DASHBOARD_USER;
      const PASS_OK = import.meta.env.DASHBOARD_PASS;

      if (!USER_OK || !PASS_OK) {
        return withSecurityHeaders(new Response("Configuration d'authentification manquante", { status: 500 }), true);
      }

      try {
        const isLocked = await kv.get(`brute_force_lock:${userIP}`);
        if (isLocked) {
          return withSecurityHeaders(
            new Response("Trop de tentatives. Réessayez dans 15 minutes.", { status: 429 }),
            true
          );
        }
      } catch (e) {
        console.warn("KV brute-force check indisponible");
      }

      const auth = context.request.headers.get("Authorization");
      if (auth) {
        const match = auth.match(/^Basic\s+(.+)$/i);
        if (match) {
          try {
            const decoded = Buffer.from(match[1].trim(), "base64").toString("utf8");
            const sepIndex = decoded.indexOf(":");
            if (sepIndex > 0) {
              const user = decoded.slice(0, sepIndex);
              const pass = decoded.slice(sepIndex + 1);

              if (safeEqual(user, USER_OK) && safeEqual(pass, PASS_OK)) {
                kv.del(`failed_attempts:${userIP}`).catch(() => {});
                return withSecurityHeaders(await next(), true);
              }
            }
          } catch (decodeError) {
            console.warn("Middleware: Échec décodage Basic Auth", decodeError);
          }
        }

        const { count } = await checkRateLimit(`failed_attempts:${userIP}`, 5, 900);
        if (count >= 5) {
          await kv.set(`brute_force_lock:${userIP}`, "true", { ex: 900 }).catch(() => {});
          await kv.del(`failed_attempts:${userIP}`).catch(() => {});
        }
      }
    } catch (error) {
      console.error("Middleware Error:", error);
      return withSecurityHeaders(new Response("Erreur d'authentification", { status: 500 }), true);
    }

    return withSecurityHeaders(
      new Response("Accès restreint", {
        status: 401,
        headers: {
          "WWW-Authenticate": 'Basic realm="Administration"',
        },
      }),
      true
    );
  }

  return withSecurityHeaders(await next(), false);
};
