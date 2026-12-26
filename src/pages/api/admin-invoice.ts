import type { APIRoute } from 'astro';
import Stripe from 'stripe';

export const prerender = false;

const stripe = new Stripe(import.meta.env.STRIPE_SECRET_KEY);

const NO_STORE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

export const GET: APIRoute = async ({ url }) => {
  const adminPi = url.searchParams.get('admin_pi');

  if (!adminPi || !/^pi_[a-zA-Z0-9]{10,100}$/.test(adminPi)) {
    return new Response(JSON.stringify({ error: 'Identifiant de paiement invalide.' }), {
      status: 400,
      headers: NO_STORE,
    });
  }

  try {
    const sessions = await stripe.checkout.sessions.list({
      payment_intent: adminPi,
      limit: 1,
    });

    const session = sessions.data[0];
    if (!session) {
      return new Response(JSON.stringify({ error: 'Session de paiement introuvable.' }), {
        status: 404,
        headers: NO_STORE,
      });
    }

    const lineItems = await stripe.checkout.sessions.listLineItems(session.id, { limit: 100 });

    return new Response(
      JSON.stringify({
        id: session.id,
        order_id: adminPi,
        amount_total: session.amount_total,
        customer_details: session.customer_details,
        created: session.created,
        metadata: session.metadata,
        line_items: lineItems.data,
      }),
      { status: 200, headers: NO_STORE }
    );
  } catch (error) {
    console.error('Erreur API admin-invoice:', error);
    return new Response(JSON.stringify({ error: 'Impossible de charger la facture.' }), {
      status: 500,
      headers: NO_STORE,
    });
  }
};
