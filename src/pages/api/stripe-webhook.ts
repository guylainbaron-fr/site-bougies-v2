import type { APIRoute } from 'astro';
import Stripe from 'stripe';
import { kv } from '../../lib/kv';
import type { Produit } from '../../lib/produits-admin';
import { acquireKvLock, withCatalogLock } from '../../lib/security';

export const prerender = false;

const stripe = new Stripe(import.meta.env.STRIPE_SECRET_KEY);
const endpointSecret = import.meta.env.STRIPE_WEBHOOK_SECRET;

export const POST: APIRoute = async ({ request }) => {
    const signature = request.headers.get('stripe-signature');
    const body = await request.text();

    if (!signature) {
        return new Response('Signature manquante', { status: 400 });
    }
    if (!endpointSecret) {
        console.error("Erreur: STRIPE_WEBHOOK_SECRET non défini.");
        return new Response('Erreur de configuration serveur', { status: 500 });
    }

    let event: Stripe.Event;

    try {
        event = stripe.webhooks.constructEvent(body, signature, endpointSecret);
    } catch (err) {
        console.error('Webhook signature verification failed:', err);
        return new Response('Signature invalide', { status: 400 });
    }

    // Idempotence : évite tout re-traitement sur un retry Stripe
    const eventLockKey = `stripe_event:${event.id}`;
    const firstProcessing = await acquireKvLock(eventLockKey, '1', 60 * 60 * 24 * 7);
    if (!firstProcessing) {
        return new Response(JSON.stringify({ received: true, duplicate: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    }

    if (event.type === 'checkout.session.expired') {
        const session = event.data.object as Stripe.Checkout.Session;
        const lockedItemsIds = session.metadata?.locked_unique_items;

        if (lockedItemsIds) {
            const idsToUnlock = lockedItemsIds.split(',').map((s) => s.trim()).filter(Boolean);

            try {
                await withCatalogLock(async () => {
                    const allProductsData = await kv.get("boutique:produits");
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
            } catch (dbError) {
                await kv.del(eventLockKey).catch(() => {});
                console.error(`Failed to restock item(s) ${lockedItemsIds}:`, dbError);
                return new Response('Erreur base de données', { status: 500 });
            }
        }
    }

    return new Response(JSON.stringify({ received: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
};
