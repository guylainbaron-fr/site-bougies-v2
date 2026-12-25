import type { APIRoute } from "astro";
import { kv } from "../../lib/kv";

export const prerender = false;

export interface Produit {
    id: string;
    nom: string;
    categorie: string;
    prix: number;
    poids: string;
    parfum: string;
    image: string;
    image2: string;
    image3: string;
    image4: string;
    description: string;
    stock: number;
    isUnique: boolean;
    ordre: number;
    enMagasinUniquement: boolean;
}

const NO_STORE = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
};

export const POST: APIRoute = async ({ request }) => {
    try {
        const { action, payload } = await request.json();

        const data = await kv.get("boutique:produits");
        let produits = (Array.isArray(data) ? data : []) as Produit[];

        if (action === "upsert") {
            if (!payload || typeof payload.nom !== "string" || payload.nom.trim() === "") {
                return new Response(JSON.stringify({ error: "Nom du produit manquant" }), { status: 400, headers: NO_STORE });
            }

            const newProduct: Produit = {
                id: typeof payload.id === "string" ? payload.id : "",
                nom: payload.nom.trim(),
                categorie: typeof payload.categorie === "string" ? payload.categorie.trim() : "Divers",
                prix: typeof payload.prix === "number" && payload.prix >= 0 ? parseFloat(payload.prix.toFixed(2)) : 0,
                poids: typeof payload.poids === "string" ? payload.poids.trim() : "",
                parfum: typeof payload.parfum === "string" ? payload.parfum.trim() : "",
                image: typeof payload.image === "string" ? payload.image.trim() : "",
                image2: typeof payload.image2 === "string" ? payload.image2.trim() : "",
                image3: typeof payload.image3 === "string" ? payload.image3.trim() : "",
                image4: typeof payload.image4 === "string" ? payload.image4.trim() : "",
                description: typeof payload.description === "string" ? payload.description.trim() : "",
                stock: typeof payload.stock === "number" && payload.stock >= 0 ? Math.floor(payload.stock) : 0,
                isUnique: typeof payload.isUnique === "boolean" ? payload.isUnique : false,
                ordre: typeof payload.ordre === "number" && payload.ordre >= 1 ? Math.floor(payload.ordre) : 1,
                enMagasinUniquement: typeof payload.enMagasinUniquement === "boolean" ? payload.enMagasinUniquement : false,
            };

            const index = produits.findIndex((p) => p.id === payload.id);
            if (index !== -1) {
                produits[index] = { ...produits[index], ...newProduct };
            } else {
                produits.unshift(newProduct);
            }
        }

        if (action === "reorder") {
            if (!Array.isArray(payload)) {
                return new Response(JSON.stringify({ error: "Payload de réorganisation invalide" }), { status: 400, headers: NO_STORE });
            }
            const reorderedProducts: Produit[] = payload.map((item) => {
                if (typeof item.id !== "string" || typeof item.ordre !== "number" || item.ordre < 1) {
                    throw new Error("Élément de réorganisation invalide");
                }
                const originalProduct = produits.find((p) => p.id === item.id);
                if (!originalProduct) throw new Error(`Produit ${item.id} non trouvé`);
                return { ...originalProduct, ordre: Math.floor(item.ordre) };
            });
            produits = reorderedProducts;
        }

        if (action === "delete") {
            produits = produits.filter((p) => p.id !== payload.id);
        }

        await kv.set("boutique:produits", produits);
        return new Response(JSON.stringify({ success: true }), { status: 200, headers: NO_STORE });
    } catch (e) {
        return new Response(JSON.stringify({ error: "Erreur Base de données" }), { status: 500, headers: NO_STORE });
    }
};