import type { APIRoute } from 'astro';
import Stripe from 'stripe';
import { kv } from '../../lib/kv';
import type { Produit } from '../../lib/produits-admin';
import {
    checkRateLimit,
    getClientIp,
    isSameOrigin,
    resolveSafeSiteUrl,
    withCatalogLock,
} from '../../lib/security';

export const prerender = false;

const stripe = new Stripe(import.meta.env.STRIPE_SECRET_KEY);

const NO_STORE = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
};

const PAYS_AUTORISES_STRIPE: Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[] = [
    'FR', 'BE', 'LU', 'CH', 'DE', 'NL', 'ES', 'IT', 'PT', 'GB', 'US', 'CA',
    'AU', 'AT', 'DK', 'FI', 'GR', 'IE', 'NO', 'SE', 'JP', 'NZ', 'SG',
];

const PAYS_MONDIAL_RELAY = new Set(['FR', 'BE', 'LU', 'NL', 'ES', 'PT', 'IT']);

function calculFraisPortServeur(weight: number, method: string = 'colissimo', country: string = 'FR'): number {
    const totalWeight = weight > 0 ? weight + 300 : 0;
    if (totalWeight <= 0) return 0;

    if (method === 'mondialrelay') {
        if (country === 'FR') {
            if (totalWeight <= 500) return 4.90; if (totalWeight <= 1000) return 5.50; if (totalWeight <= 2000) return 7.20; if (totalWeight <= 3000) return 8.50; if (totalWeight <= 5000) return 11.90; if (totalWeight <= 7000) return 14.50; if (totalWeight <= 10000) return 16.50; return -1;
        }
        if (['BE', 'LU'].includes(country)) {
            if (totalWeight <= 500) return 5.20; if (totalWeight <= 1000) return 5.90; if (totalWeight <= 2000) return 7.90; if (totalWeight <= 5000) return 12.90; return -1;
        }
        if (['ES', 'PT', 'NL', 'IT'].includes(country)) {
            if (totalWeight <= 500) return 9.90; if (totalWeight <= 1000) return 10.90; if (totalWeight <= 2000) return 12.90; if (totalWeight <= 5000) return 15.90; return -1;
        }
        return -1;
    }

    const zoneUE = ['BE', 'LU', 'DE', 'NL', 'IT', 'ES', 'PT', 'CH', 'AT', 'IE', 'SE', 'DK', 'FI', 'GR', 'NO'];
    const zoneEuropeEst = ['GB'];
    const zoneAmeriques = ['US', 'CA'];
    const zoneAsieOceanie = ['JP', 'AU', 'NZ', 'SG'];

    if (country === 'FR') {
        if (totalWeight <= 250) return 6.00; if (totalWeight <= 500) return 8.00; if (totalWeight <= 1000) return 10.00; if (totalWeight <= 2000) return 11.50; if (totalWeight <= 5000) return 18.00; if (totalWeight <= 10000) return 26.50; return -1;
    } else if (zoneUE.includes(country)) {
        if (totalWeight <= 500) return 14.00; if (totalWeight <= 1000) return 17.00; if (totalWeight <= 2000) return 19.50; if (totalWeight <= 5000) return 26.00; return -1;
    } else if (zoneEuropeEst.includes(country)) {
        if (totalWeight <= 500) return 20.00; if (totalWeight <= 1000) return 24.00; if (totalWeight <= 2000) return 28.00; if (totalWeight <= 5000) return 35.00; return -1;
    } else if (zoneAmeriques.includes(country) || zoneAsieOceanie.includes(country)) {
        if (totalWeight <= 500) return 29.00; if (totalWeight <= 1000) return 33.00; if (totalWeight <= 2000) return 45.00; if (totalWeight <= 5000) return 65.00; return -1;
    }

    return -1;
}

function parseWeight(weightInput: unknown): number {
    if (typeof weightInput === 'number') return Number.isFinite(weightInput) && weightInput >= 0 ? weightInput : 0;
    if (!weightInput) return 0;
    const cleaned = String(weightInput).replace(/[^\d.]/g, '');
    const parsed = parseFloat(cleaned);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function cleanMeta(input: unknown, maxLen: number): string {
    if (typeof input !== 'string') return '';
    return input.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, maxLen);
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
    const reqUrl = new URL(request.url);
    if (!isSameOrigin(request, reqUrl)) {
        return new Response(JSON.stringify({ error: "Origine non autorisée." }), { status: 403, headers: NO_STORE });
    }

    const ip = getClientIp(request, clientAddress);
    const { allowed } = await checkRateLimit(`rate_limit_checkout:${ip}`, 10, 60);
    if (!allowed) {
        return new Response(JSON.stringify({ error: "Trop de tentatives. Patientez un instant." }), { status: 429, headers: NO_STORE });
    }

    let lockedIdsForRollback: string[] = [];

    try {
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object') {
            return new Response(JSON.stringify({ error: "Requête invalide." }), { status: 400, headers: NO_STORE });
        }

        const { cartItems, shippingMethod, relayData, colissimoCountry } = body;

        const siteUrl = resolveSafeSiteUrl(import.meta.env.DEV);
        if (!siteUrl) {
            return new Response(JSON.stringify({ error: "Configuration du site invalide." }), { status: 500, headers: NO_STORE });
        }

        if (!Array.isArray(cartItems) || cartItems.length === 0 || cartItems.length > 50) {
            return new Response(JSON.stringify({ error: "Le panier est vide ou invalide." }), { status: 400, headers: NO_STORE });
        }

        const method = shippingMethod === 'mondialrelay' ? 'mondialrelay' : 'colissimo';
        const rawCountry = method === 'mondialrelay' ? relayData?.country : colissimoCountry;
        const shippingCountry = (typeof rawCountry === 'string' ? rawCountry : 'FR').trim().toUpperCase();

        if (!PAYS_AUTORISES_STRIPE.includes(shippingCountry as any)) {
            return new Response(JSON.stringify({ error: "Pays de livraison non desservi." }), { status: 400, headers: NO_STORE });
        }
        if (method === 'mondialrelay' && !PAYS_MONDIAL_RELAY.has(shippingCountry)) {
            return new Response(JSON.stringify({ error: "Mondial Relay indisponible pour ce pays." }), { status: 400, headers: NO_STORE });
        }

        const relayId = cleanMeta(relayData?.id, 30);
        const relayName = cleanMeta(relayData?.name, 120);
        const relayAddress = cleanMeta(relayData?.address, 220);
        const infosRelais = method === 'mondialrelay' && relayId && relayName && relayAddress
            ? `${relayName} (${relayId}) - ${relayAddress}`.slice(0, 450)
            : '';

        if (method === 'mondialrelay' && !infosRelais) {
            return new Response(JSON.stringify({ error: "Aucun point relais valide sélectionné." }), { status: 400, headers: NO_STORE });
        }

        // Validation stricte + réservation atomique sous verrou KV
        const prepResult = await withCatalogLock(async () => {
            const storedProductsData = await kv.get("boutique:produits");
            const storedProducts: Produit[] = Array.isArray(storedProductsData) ? storedProductsData : [];
            const productMap = new Map<string, Produit>();
            storedProducts.forEach(p => {
                if (p && p.id) productMap.set(p.id, p);
            });

            // Fusionne d'éventuelles lignes dupliquées par ID produit pour vérifier le stock cumulé
            const requestedQtyById = new Map<string, number>();
            for (const item of cartItems) {
                const productId = typeof item?.id === 'string' ? item.id.trim() : '';
                const rawQty = Number(item?.quantite);
                if (!productId || !Number.isInteger(rawQty) || rawQty < 1 || rawQty > 50) {
                    return { error: "Un article ou une quantité du panier est invalide.", status: 400 as const };
                }
                requestedQtyById.set(productId, (requestedQtyById.get(productId) || 0) + rawQty);
            }

            let totalWeight = 0;
            const line_items: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
            const uniqueItemsToLock: string[] = [];
            const summaryParts: string[] = [];

            for (const [productId, quantity] of requestedQtyById.entries()) {
                const product = productMap.get(productId);
                if (!product) {
                    return { error: "Un produit du panier n'existe plus.", status: 400 as const };
                }
                if (product.enMagasinUniquement) {
                    return { error: `L'article "${product.nom}" est disponible uniquement à l'atelier.`, status: 400 as const };
                }
                if (typeof product.prix !== 'number' || !Number.isFinite(product.prix) || product.prix <= 0) {
                    return { error: `Tarif invalide pour "${product.nom}".`, status: 400 as const };
                }
                if (product.isUnique) {
                    if (quantity > 1) {
                        return { error: `L'article "${product.nom}" est une pièce unique.`, status: 400 as const };
                    }
                    if (product.stock <= 0) {
                        return { error: `Désolé, l'article "${product.nom}" vient d'être vendu.`, status: 400 as const };
                    }
                    uniqueItemsToLock.push(product.id);
                } else if (product.stock < quantity) {
                    return { error: `Produit "${product.nom}" indisponible ou stock insuffisant.`, status: 400 as const };
                }

                const unitWeight = parseWeight(product.poids);
                totalWeight += unitWeight * quantity;
                if (totalWeight > 10000) {
                    return { error: "Poids total maximum (10 kg) dépassé.", status: 400 as const };
                }

                const imageUrl = product.image?.startsWith('http')
                    ? product.image
                    : (product.image ? `${siteUrl}${product.image}` : undefined);

                line_items.push({
                    price_data: {
                        currency: 'eur',
                        product_data: {
                            name: product.nom,
                            images: imageUrl ? [imageUrl] : [],
                            description: product.description || undefined,
                        },
                        unit_amount: Math.round(product.prix * 100),
                    },
                    quantity,
                });

                summaryParts.push(`${product.nom} (x${quantity})`);
            }

            if (line_items.length === 0) {
                return { error: "Aucun article valide dans le panier.", status: 400 as const };
            }

            const shippingFee = calculFraisPortServeur(totalWeight, method, shippingCountry);
            if (shippingFee < 0) {
                return { error: "Livraison indisponible pour ce poids ou cette destination.", status: 400 as const };
            }

            if (shippingFee > 0) {
                const methodLabel = method === 'mondialrelay' ? 'Mondial Relay' : 'Colissimo';
                line_items.push({
                    price_data: {
                        currency: 'eur',
                        product_data: {
                            name: `Livraison ${methodLabel}`,
                            description: method === 'mondialrelay'
                                ? `Livraison en Point Relais (${shippingCountry})`
                                : `Livraison à domicile (${shippingCountry})`,
                        },
                        unit_amount: Math.round(shippingFee * 100),
                    },
                    quantity: 1,
                });
            }

            if (uniqueItemsToLock.length > 0) {
                for (const idToLock of uniqueItemsToLock) {
                    const productToLock = productMap.get(idToLock);
                    if (productToLock) {
                        productToLock.stock = -1;
                    }
                }
                await kv.set("boutique:produits", Array.from(productMap.values()));
            }

            return {
                status: 200 as const,
                line_items,
                uniqueItemsToLock,
                orderSummary: summaryParts.join(', ').substring(0, 500),
            };
        });

        if ('error' in prepResult) {
            return new Response(JSON.stringify({ error: prepResult.error }), {
                status: prepResult.status,
                headers: NO_STORE,
            });
        }

        lockedIdsForRollback = prepResult.uniqueItemsToLock;
        const finalShippingCountry = shippingCountry as Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry;

        const paymentMethodTypes: Stripe.Checkout.SessionCreateParams.PaymentMethodType[] = ['card'];
        if (finalShippingCountry === 'BE') paymentMethodTypes.push('bancontact');
        if (finalShippingCountry === 'NL') paymentMethodTypes.push('ideal');
        if (['FR', 'BE', 'DE', 'LU', 'NL'].includes(finalShippingCountry)) {
            paymentMethodTypes.push('wero' as Stripe.Checkout.SessionCreateParams.PaymentMethodType);
        }

        const expiresAt = Math.floor(Date.now() / 1000) + 1800;
        const uniqueItemsMetadata = prepResult.uniqueItemsToLock.join(',');
        const paysRelais = method === 'mondialrelay' ? shippingCountry : '';

        const session = await stripe.checkout.sessions.create({
            payment_method_types: paymentMethodTypes,
            line_items: prepResult.line_items,
            mode: 'payment',
            expires_at: expiresAt,
            metadata: {
                details_commande: prepResult.orderSummary,
                mode_livraison: method,
                infos_relais: infosRelais,
                pays_relais: paysRelais,
                locked_unique_items: uniqueItemsMetadata,
            },
            shipping_address_collection: {
                allowed_countries: [finalShippingCountry],
            },
            phone_number_collection: { enabled: true },
            payment_intent_data: {
                metadata: {
                    details_commande: prepResult.orderSummary,
                    mode_livraison: method,
                    infos_relais: infosRelais,
                    pays_relais: paysRelais,
                    locked_unique_items: uniqueItemsMetadata,
                },
            },
            success_url: `${siteUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${siteUrl}/cancel?session_id={CHECKOUT_SESSION_ID}`,
        });

        return new Response(JSON.stringify({ sessionId: session.id, url: session.url }), {
            status: 200,
            headers: NO_STORE,
        });
    } catch (error) {
        if (lockedIdsForRollback.length > 0) {
            try {
                await withCatalogLock(async () => {
                    const data = await kv.get<Produit[]>("boutique:produits");
                    if (!Array.isArray(data)) return;
                    let modified = false;
                    for (const id of lockedIdsForRollback) {
                        const prod = data.find((p) => p && p.id === id);
                        if (prod && prod.stock === -1) {
                            prod.stock = 1;
                            modified = true;
                        }
                    }
                    if (modified) await kv.set("boutique:produits", data);
                });
            } catch (rollbackErr) {
                console.error("Erreur rollback pièces uniques:", rollbackErr);
            }
        }
        console.error("Erreur lors de la création de la session Stripe:", error);
        return new Response(JSON.stringify({ error: "Erreur lors de la création de la session de paiement." }), {
            status: 500,
            headers: NO_STORE,
        });
    }
};
