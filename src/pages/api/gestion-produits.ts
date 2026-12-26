import { verifyAdminToken } from "../../lib/kv";
import { executeProductAdminAction, type Produit } from "../../lib/produits-admin";

export const prerender = false;
export type { Produit };

const NO_STORE_HEADERS = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
};

export async function POST({ request }: { request: Request }) {
    if (!verifyAdminToken(request)) {
        return new Response(JSON.stringify({ error: "Non autorisé" }), {
            status: 401,
            headers: NO_STORE_HEADERS,
        });
    }

    try {
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object") {
            return new Response(JSON.stringify({ error: "Requête invalide" }), {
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
        console.error("Erreur gestion-produits:", e);
        return new Response(JSON.stringify({ error: "Erreur Base de données" }), {
            status: 500,
            headers: NO_STORE_HEADERS,
        });
    }
}
