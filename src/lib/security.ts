import { createHash, timingSafeEqual } from 'node:crypto';
import { kv } from './kv';

/**
 * Comparaison à temps constant insensible à la longueur (via empreinte SHA-256).
 * Retourne toujours false si l'une des chaînes est vide ou absente.
 */
export function safeEqual(a: string | undefined | null, b: string | undefined | null): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) {
    return false;
  }
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(hashA, hashB);
}

/**
 * Extrait et nettoie l'adresse IP du client (x-real-ip en priorité sur Vercel).
 */
export function getClientIp(request: Request, clientAddress?: string): string {
  const realIp = request.headers.get('x-real-ip');
  const forwarded = request.headers.get('x-forwarded-for');
  const raw = realIp || (forwarded ? forwarded.split(',')[0] : '') || clientAddress || 'Anonyme';
  return raw.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, 45) || 'Anonyme';
}

/**
 * Rate-limit à fenêtre fixe via KV (n'applique expire() qu'au premier incrément).
 * En cas d'indisponibilité KV, échoue ouvert par défaut sauf si failClosed = true.
 */
export async function checkRateLimit(
  key: string,
  maxRequests: number,
  windowSeconds: number,
  failClosed = false
): Promise<{ allowed: boolean; count: number }> {
  try {
    const count = await kv.incr(key);
    if (count === 1) {
      await kv.expire(key, windowSeconds);
    }
    return { allowed: count <= maxRequests, count };
  } catch (err) {
    console.warn('Rate-limit KV indisponible:', err);
    return { allowed: !failClosed, count: 0 };
  }
}

/**
 * Vérifie que la requête provient de la même origine (Origin ou Referer).
 */
export function isSameOrigin(request: Request, expectedOriginUrl: URL): boolean {
  const origin = request.headers.get('origin');
  if (origin) {
    if (origin === 'null') return false;
    try {
      return new URL(origin).host.toLowerCase() === expectedOriginUrl.host.toLowerCase();
    } catch {
      return false;
    }
  }

  const referer = request.headers.get('referer');
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === expectedOriginUrl.host.toLowerCase();
    } catch {
      return false;
    }
  }

  return false;
}

export function escapeHtml(input: unknown): string {
  if (input === null || input === undefined) return '';
  return String(input).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return ch;
    }
  });
}

export function escapeXml(input: unknown): string {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function safeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

export function isSafeImageUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeHttpsUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSafeGoogleMapsEmbedUrl(url: unknown): boolean {
  if (!isSafeHttpsUrl(url)) return false;
  try {
    const parsed = new URL((url as string).trim());
    const host = parsed.hostname.toLowerCase();
    return (
      (host === 'www.google.com' || host === 'www.google.fr' || host === 'maps.google.com' || host === 'maps.google.fr') &&
      parsed.pathname.startsWith('/maps/embed')
    );
  } catch {
    return false;
  }
}

/**
 * Résout l'URL canonique du site à partir d'une liste blanche stricte.
 */
export function resolveSafeSiteUrl(isDev: boolean): string | null {
  const configured = (import.meta.env.SITE || '').trim().replace(/\/$/, '');
  if (configured) {
    try {
      const parsed = new URL(configured);
      const allowedHosts = new Set(['jf-aniuta.fr', 'www.jf-aniuta.fr']);
      if (isDev && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
        return configured;
      }
      if (parsed.protocol === 'https:' && (allowedHosts.has(parsed.hostname.toLowerCase()) || parsed.hostname.endsWith('.vercel.app'))) {
        return configured;
      }
    } catch {
      return null;
    }
  }
  return isDev ? 'http://localhost:4321' : 'https://jf-aniuta.fr';
}

/**
 * Pose un verrou atomique KV (`nx: true`) avec TTL.
 */
export async function acquireKvLock(key: string, value: string, ttlSeconds: number): Promise<boolean> {
  const res = await kv.set(key, value, { nx: true, ex: ttlSeconds });
  return res === 'OK';
}

/**
 * Verrou distribué léger via KV pour sérialiser les mutations sur `boutique:produits`.
 */
export async function withCatalogLock<T>(fn: () => Promise<T>, lockKey = 'lock:boutique:produits'): Promise<T> {
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const maxAttempts = 15;
  let acquired = false;

  for (let i = 0; i < maxAttempts; i++) {
    if (await acquireKvLock(lockKey, token, 10)) {
      acquired = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 80 + i * 20));
  }

  if (!acquired) {
    throw new Error('LOCK_TIMEOUT');
  }

  try {
    return await fn();
  } finally {
    try {
      const current = await kv.get<string>(lockKey);
      if (current === token) {
        await kv.del(lockKey);
      }
    } catch {
      // Le TTL de 10s libérera le verrou si la suppression échoue
    }
  }
}
