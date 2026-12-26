import type { APIRoute } from 'astro';
import { executeProductAdminAction } from '../../lib/produits-admin';

export const prerender = false;

const NO_STORE_HEADERS = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
};

export const POST: APIRoute = async ({ request }) => {
    try {
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object') {
            return new Response(JSON.stringify({ error: 'Requête invalide' }), {
                status: 400,
                headers: NO_STORE_HEADERS,
            });
        }

        const result = await executeProductAdminAction(body.action, body.payload);
        return new Response(JSON.stringify(result.body), {
            status: result.status,
            headers: NO_STORE_HEADERS,
        });
    } catch (e) {
        console.error('Erreur Proxy Admin:', e);
        return new Response(JSON.stringify({ error: 'Erreur interne du proxy admin' }), {
            status: 500,
            headers: NO_STORE_HEADERS,
        });
    }
};
