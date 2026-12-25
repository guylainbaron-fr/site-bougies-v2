import type { APIRoute } from 'astro';
import Stripe from 'stripe';
import { kv } from '../../lib/kv';

const stripe = new Stripe(import.meta.env.STRIPE_SECRET_KEY);

const NO_STORE = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
};

const MAX_INVOICE_AGE_SECONDS = 60 * 60; // 1 heure

export const GET: APIRoute = async ({ request }) => {
    const url = new URL(request.url);
    const sessionId = url.searchParams.get('session_id');

    if (url.searchParams.get('admin_pi')) {
        return new Response(
            JSON.stringify({ error: "Accès réservé à l'administration." }),
            { status: 403, headers: NO_STORE }
        );
    }

    if (!sessionId) {
        return new Response(
            JSON.stringify({ error: "Identifiant de session manquant." }),
            { status: 400, headers: NO_STORE }
        );
    }

    try {
        const claimKey = `invoice_claimed:${sessionId}`;
        const isClaimed = await kv.get(claimKey);

        if (isClaimed) {
            return new Response(
                JSON.stringify({ error: "Cette facture a déjà été consultée et le lien a expiré." }),
                { status: 403, headers: NO_STORE }
            );
        }

        const session = await stripe.checkout.sessions.retrieve(sessionId);

        const nowSec = Math.floor(Date.now() / 1000);
        if (!session.created || nowSec - session.created > MAX_INVOICE_AGE_SECONDS) {
            return new Response(
                JSON.stringify({ error: "Ce lien de facture a expiré." }),
                { status: 403, headers: NO_STORE }
            );
        }

        if (session.payment_status !== 'paid') {
            return new Response(
                JSON.stringify({ error: "Le paiement pour cette session n'est pas confirmé." }),
                { status: 402, headers: NO_STORE }
            );
        }

        // Posé après vérif de paiement (et idéalement en NX / setIfNotExists si dispo dans ton lib/kv)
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
        console.error("Erreur API claim-invoice:", error);
        return new Response(
            JSON.stringify({ error: "Impossible de récupérer les détails de la commande." }),
            { status: 500, headers: NO_STORE }
        );
    }
};