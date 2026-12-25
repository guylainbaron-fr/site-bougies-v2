import type { APIRoute } from 'astro';
import Stripe from 'stripe';

const stripe = new Stripe(import.meta.env.STRIPE_SECRET_KEY);

const NO_STORE = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

function safeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

function isBasicAuthValid(request: Request): boolean {
  const userOk = import.meta.env.DASHBOARD_USER;
  const passOk = import.meta.env.DASHBOARD_PASS;
  if (!userOk || !passOk) return false;

  const auth = request.headers.get('authorization');
  if (!auth) return false;

  const [scheme, encoded] = auth.split(' ');
  if (scheme?.toLowerCase() !== 'basic' || !encoded) return false;

  try {
    const decoded = atob(encoded);
    const sep = decoded.indexOf(':');
    if (sep === -1) return false;
    const user = decoded.slice(0, sep);
    const pass = decoded.slice(sep + 1);
    return safeCompare(user, userOk) && safeCompare(pass, passOk);
  } catch {
    return false;
  }
}

export const GET: APIRoute = async ({ request }) => {
  if (!isBasicAuthValid(request)) {
    return new Response(
      JSON.stringify({ error: 'Authentification administrateur requise.' }),
      {
        status: 401,
        headers: {
          ...NO_STORE,
          'WWW-Authenticate': 'Basic realm="Administration"',
        },
      }
    );
  }

  const url = new URL(request.url);
  const adminPi = url.searchParams.get('admin_pi')?.trim();

  if (!adminPi) {
    return new Response(
      JSON.stringify({ error: 'Identifiant de paiement manquant.' }),
      { status: 400, headers: NO_STORE }
    );
  }

  try {
    const sessions = await stripe.checkout.sessions.list({
      payment_intent: adminPi,
      limit: 1,
    });

    if (sessions.data.length === 0) {
      return new Response(
        JSON.stringify({ error: 'Aucune session de paiement trouvée pour cet identifiant.' }),
        { status: 404, headers: NO_STORE }
      );
    }

    const session = sessions.data[0];

    if (session.payment_status !== 'paid') {
      return new Response(
        JSON.stringify({ error: "Le paiement pour cette session n'est pas confirmé." }),
        { status: 402, headers: NO_STORE }
      );
    }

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
    console.error('Erreur API admin-invoice:', error);
    return new Response(
      JSON.stringify({ error: 'Impossible de récupérer les détails de la commande.' }),
      { status: 500, headers: NO_STORE }
    );
  }
};