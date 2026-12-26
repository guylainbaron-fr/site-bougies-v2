// src/lib/kv.ts
import { createClient } from "@vercel/kv";
import { createHash, timingSafeEqual } from "node:crypto";

// Comparaison à temps constant insensible à la longueur
function safeCompare(a: string | undefined | null, b: string | undefined | null): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length === 0 || b.length === 0) {
    return false;
  }
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

export const kv = createClient({
  url: import.meta.env.KV_REST_API_URL,
  token: import.meta.env.KV_REST_API_TOKEN,
});

export function verifyAdminToken(request: Request): boolean {
  const expected = import.meta.env.ADMIN_TOKEN;
  if (typeof expected !== "string" || expected.length === 0) {
    return false;
  }
  const auth = request.headers.get("Authorization");
  if (!auth) return false;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  return safeCompare(match[1], expected);
}
