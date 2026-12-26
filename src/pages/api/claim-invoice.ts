import type { APIRoute } from 'astro';
import Stripe from 'stripe';
import { kv } from '../../lib/kv';
import { acquireKvLock, checkRateLimit, getClientIp } from '../../lib/security';

export const prerender = false;

const stripe = new Stripe(import.meta.env.STRIPE_SECRET_KEY);

const NO_STORE = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
};

const MAX_INVOICE_AGE_SECONDS = 60 * 60; // 1 heure
const SESSION_ID_REGEX = /^cs_(test|live)_[a-zA-Z0-9]{10,120}$/;

export const GET: APIRoute = async ({ request, clientAddress }) => {
    const url = new URL(request.url);
    const sessionId = url.searchParams.get('session_id')?.trim() || '';

    if (url.searchParams.get('admin_pi')) {
        return new Response(
            JSON.stringify({ error: "Accès réservé à l'administration." }),
            { status: 403, headers: NO_STORE }
        );
    }

    const ip = getClientIp(request, clientAddress);
    const { allowed } = await checkRateLimit(`rate_limit_invoice:${ip}`, 15, 60);
    if (!allowed) {
        return new Response(
            JSON.stringify({ error: "Trop de requêtes. Réessayez dans une minute." }),
            { status: 429, headers: NO_STORE }
        );
    }

    if (!sessionId || !SESSION_ID_REGEX.test(sessionId)) {
        return new Response(
            JSON.stringify({ error: "Identifiant de session invalide." }),
            { status: 400, headers: NO_STORE }
        );
    }

    const claimKey = `invoice_claimed:${sessionId}`;
    let lockAcquired = false;

    try {
        // Verrou atomique pour éviter toute lecture concurrente (TOCTOU)
        const acquired = await acquireKvLock(claimKey, 'pending', 86400);
        if (!acquired) {
            return new Response(
                JSON.stringify({ error: "Cette facture a déjà été consultée et le lien a expiré." }),
                { status: 403, headers: NO_STORE }
            );
        }
        lockAcquired = true;

        const session = await stripe.checkout.sessions.retrieve(sessionId);

        const nowSec = Math.floor(Date.now() / 1000);
        if (!session.created || nowSec - session.created > MAX_INVOICE_AGE_SECONDS) {
            await kv.del(claimKey).catch(() => {});
            lockAcquired = false;
            return new Response(
                JSON.stringify({ error: "Ce lien de facture a expiré." }),
                { status: 403, headers: NO_STORE }
            );
        }

        if (session.payment_status !== 'paid') {
            await kv.del(claimKey).catch(() => {});
            lockAcquired = false;
            return new Response(
                JSON.stringify({ error: "Le paiement pour cette session n'est pas confirmé." }),
                { status: 402, headers: NO_STORE }
            );
        }

        await kv.set(claimKey, 'true', { ex: 86400 });
        const lineItems = await stripe.checkout.sessions.listLineItems(session.id, { limit: 100 });

        return new Response(
            JSON.stringify({
                id: session.id,
                order_id: session.payment_intent,
                amount_total: session.amount_total,
                customer_details: session.customer_details,
                created: session.created,
                metadata: session.metadata,
                line_items: lineItems.data,
            }),
            { status: 200, headers: NO_STORE }
        );
    } catch (error) {
        if (lockAcquired) {
            await kv.del(claimKey).catch(() => {});
        }
        console.error("Erreur API claim-invoice:", error);
        return new Response(
            JSON.stringify({ error: "Impossible de récupérer les détails de la commande." }),
            { status: 500, headers: NO_STORE }
        );
    }
};
