import type { APIRoute } from 'astro';
import Stripe from 'stripe';

export const prerender = false;

const stripe = new Stripe(import.meta.env.STRIPE_SECRET_KEY);

const NO_STORE = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
};

export const GET: APIRoute = async () => {
    try {
        const sessions = await stripe.checkout.sessions.list({
            limit: 100,
            status: 'complete',
            expand: ['data.payment_intent', 'data.line_items']
        });

        const orders = sessions.data.map(session => {
            const paymentIntent = session.payment_intent as Stripe.PaymentIntent;
            const items = session.line_items?.data || [];
            const panierItems = items
                .filter(item => !item.description?.toLowerCase().includes('livraison') && !item.description?.toLowerCase().includes('emballage'))
                .map(item => ({
                    quantity: item.quantity || 1,
                    description: (item.description || '').trim(),
                }));

            return {
                id: session.id,
                created: session.created,
                sessionId: session.id,
                paymentIntentId: paymentIntent?.id || null,
                date: new Date(session.created * 1000).toLocaleString('fr-FR', {
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    timeZone: 'Europe/Paris'
                }),
                client: session.customer_details?.name || 'Client',
                email: session.customer_details?.email || '',
                telephone: session.customer_details?.phone || null,
                adresse: paymentIntent?.shipping?.address || session.customer_details?.address || null,
                total: session.amount_total ? session.amount_total / 100 : 0,
                panierItems,
                panierText: session.metadata?.details_commande || null,
                mode_livraison: session.metadata?.mode_livraison || 'colissimo',
                infos_relais: session.metadata?.infos_relais || null,
                pays_relais: session.metadata?.pays_relais || null,
                statut_paiement: session.payment_status,
                statut_livraison: paymentIntent?.metadata?.statut_livraison || 'en_attente',
                archived: paymentIntent?.metadata?.archived === 'true'
            };
        });

        return new Response(JSON.stringify(orders), { status: 200, headers: NO_STORE });
    } catch (error) {
        console.error("Erreur listing commandes:", error);
        return new Response(JSON.stringify({ error: "Impossible de récupérer les commandes" }), { status: 500, headers: NO_STORE });
    }
};
