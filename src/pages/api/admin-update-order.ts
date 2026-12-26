import type { APIRoute } from 'astro';
import Stripe from 'stripe';

export const prerender = false;

const stripe = new Stripe(import.meta.env.STRIPE_SECRET_KEY);

const NO_STORE = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
};

export const POST: APIRoute = async ({ request }) => {
    try {
        const body = await request.json().catch(() => null);
        const paymentIntentId = typeof body?.paymentIntentId === 'string' ? body.paymentIntentId.trim() : '';
        const statut_livraison = body?.statut_livraison;
        const archived = body?.archived;

        if (!/^pi_[a-zA-Z0-9]{10,100}$/.test(paymentIntentId)) {
            return new Response(JSON.stringify({ error: "ID de paiement invalide" }), { status: 400, headers: NO_STORE });
        }

        const metadata: Record<string, string> = {};

        if (statut_livraison !== undefined) {
            if (statut_livraison !== 'en_attente' && statut_livraison !== 'expedie') {
                return new Response(JSON.stringify({ error: "Statut de livraison invalide" }), { status: 400, headers: NO_STORE });
            }
            metadata.statut_livraison = statut_livraison === 'en_attente' ? "" : statut_livraison;
        }

        if (archived !== undefined) {
            if (archived !== 'true' && archived !== '') {
                return new Response(JSON.stringify({ error: "Statut d'archivage invalide" }), { status: 400, headers: NO_STORE });
            }
            metadata.archived = archived;
        }

        if (Object.keys(metadata).length === 0) {
            return new Response(JSON.stringify({ error: "Aucune mise à jour fournie" }), { status: 400, headers: NO_STORE });
        }

        await stripe.paymentIntents.update(paymentIntentId, { metadata });

        return new Response(JSON.stringify({ success: true }), { status: 200, headers: NO_STORE });
    } catch (error) {
        console.error("Erreur mise à jour commande:", error);
        return new Response(JSON.stringify({ error: "Erreur serveur" }), { status: 500, headers: NO_STORE });
    }
};
