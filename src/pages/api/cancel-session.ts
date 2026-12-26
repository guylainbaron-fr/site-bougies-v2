import type { APIRoute } from 'astro';
import Stripe from 'stripe';
import { kv } from '../../lib/kv';
import type { Produit } from '../../lib/produits-admin';
import { acquireKvLock, checkRateLimit, getClientIp, withCatalogLock } from '../../lib/security';

export const prerender = false;

const stripe = new Stripe(import.meta.env.STRIPE_SECRET_KEY);

const NO_STORE = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
};

const SESSION_ID_REGEX = /^cs_(test|live)_[a-zA-Z0-9]{10,120}$/;

export const POST: APIRoute = async ({ request, clientAddress }) => {
    const ip = getClientIp(request, clientAddress);
    const { allowed } = await checkRateLimit(`rate_limit_cancel:${ip}`, 15, 60);
    if (!allowed) {
        return new Response(JSON.stringify({ error: "Trop de requêtes." }), { status: 429, headers: NO_STORE });
    }

    let cancelLockKey = '';
    let lockAcquired = false;

    try {
        const body = await request.json().catch(() => null);
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';

        if (!SESSION_ID_REGEX.test(sessionId)) {
            return new Response(JSON.stringify({ error: "ID de session invalide" }), { status: 400, headers: NO_STORE });
        }

        cancelLockKey = `cancel_lock:${sessionId}`;
        const locked = await acquireKvLock(cancelLockKey, '1', 60);
        if (!locked) {
            return new Response(JSON.stringify({ success: true, message: "Annulation déjà en cours." }), { status: 200, headers: NO_STORE });
        }
        lockAcquired = true;

        const session = await stripe.checkout.sessions.retrieve(sessionId);

        if (session.payment_status === 'paid' || session.status === 'expired') {
            return new Response(JSON.stringify({ success: true, message: "Aucune action requise." }), { status: 200, headers: NO_STORE });
        }

        const lockedItemsIds = session.metadata?.locked_unique_items;
        if (lockedItemsIds) {
            const idsToUnlock = lockedItemsIds.split(',').map((s) => s.trim()).filter(Boolean);
            await withCatalogLock(async () => {
                const allProductsData = await kv.get<Produit[]>("boutique:produits");
                const allProducts: Produit[] = Array.isArray(allProductsData) ? allProductsData : [];
                let wasModified = false;

                for (const idToUnlock of idsToUnlock) {
                    const productToUnlock = allProducts.find(p => p && p.id === idToUnlock);
                    if (productToUnlock && productToUnlock.stock === -1) {
                        productToUnlock.stock = 1;
                        wasModified = true;
                    }
                }

                if (wasModified) {
                    await kv.set("boutique:produits", allProducts);
                }
            });
        }

        await stripe.checkout.sessions.expire(sessionId);

        return new Response(JSON.stringify({ success: true }), { status: 200, headers: NO_STORE });
    } catch (error) {
        if (lockAcquired && cancelLockKey) {
            await kv.del(cancelLockKey).catch(() => {});
        }
        console.error("Erreur lors de l'annulation de la session:", error);
        return new Response(JSON.stringify({ error: "Impossible d'annuler la session." }), { status: 500, headers: NO_STORE });
    }
};
