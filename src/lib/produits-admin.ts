import { kv } from './kv';
import { isSafeImageUrl, withCatalogLock } from './security';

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
  image4?: string;
  description: string;
  stock: number;
  isUnique: boolean;
  ordre: number;
  enMagasinUniquement: boolean;
}

const ALLOWED_CATEGORIES = new Set(['Bougies', 'Sculptures', 'Tableaux', 'Accessoires']);

function sanitizeOptionalImageUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return isSafeImageUrl(trimmed) ? trimmed.slice(0, 1000) : '';
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim().slice(0, maxLen);
}

export async function executeProductAdminAction(
  action: unknown,
  payload: any
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (action !== 'upsert' && action !== 'reorder' && action !== 'delete') {
    return { status: 400, body: { error: 'Action invalide' } };
  }

  return await withCatalogLock(async () => {
    const data = await kv.get('boutique:produits');
    let produits = (Array.isArray(data) ? data : []) as Produit[];

    if (action === 'upsert') {
      const nom = sanitizeText(payload?.nom, 160);
      if (!nom) {
        return { status: 400, body: { error: 'Nom du produit manquant' } };
      }

      const rawId = sanitizeText(payload?.id, 120);
      const id =
        rawId && /^[a-z0-9-]+$/i.test(rawId)
          ? rawId.toLowerCase()
          : nom
              .toLowerCase()
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-+|-+$/g, '')
              .slice(0, 100);

      if (!id) {
        return { status: 400, body: { error: 'Identifiant produit invalide' } };
      }

      const rawCategorie = sanitizeText(payload?.categorie, 40);
      const categorie = ALLOWED_CATEGORIES.has(rawCategorie) ? rawCategorie : 'Bougies';

      const rawPrix = Number(payload?.prix);
      const prix = Number.isFinite(rawPrix) && rawPrix >= 0 && rawPrix <= 100000
        ? parseFloat(rawPrix.toFixed(2))
        : 0;

      const rawStock = Number(payload?.stock);
      const stock =
        Number.isFinite(rawStock) && rawStock >= -1 && rawStock <= 100000
          ? Math.floor(rawStock)
          : 0;

      const rawOrdre = Number(payload?.ordre);
      const ordre =
        Number.isFinite(rawOrdre) && rawOrdre >= 1 && rawOrdre <= 100000
          ? Math.floor(rawOrdre)
          : 1;

      const image = sanitizeOptionalImageUrl(payload?.image);
      if (payload?.image && String(payload.image).trim() && !image) {
        return { status: 400, body: { error: "URL d'image principale invalide" } };
      }

      const newProduct: Produit = {
        id,
        nom,
        categorie,
        prix,
        poids: sanitizeText(payload?.poids, 30),
        parfum: sanitizeText(payload?.parfum, 120),
        image,
        image2: sanitizeOptionalImageUrl(payload?.image2),
        image3: sanitizeOptionalImageUrl(payload?.image3),
        image4: sanitizeOptionalImageUrl(payload?.image4),
        description: sanitizeText(payload?.description, 2000),
        stock,
        isUnique: typeof payload?.isUnique === 'boolean' ? payload.isUnique : false,
        ordre,
        enMagasinUniquement:
          typeof payload?.enMagasinUniquement === 'boolean' ? payload.enMagasinUniquement : false,
      };

      const index = produits.findIndex((p) => p.id === id);
      if (index !== -1) {
        produits[index] = { ...produits[index], ...newProduct };
      } else {
        produits.unshift(newProduct);
      }
    }

    if (action === 'reorder') {
      if (!Array.isArray(payload) || payload.length > 1000) {
        return { status: 400, body: { error: 'Payload de réorganisation invalide' } };
      }
      const reorderedProducts: Produit[] = [];
      for (const item of payload) {
        if (
          !item ||
          typeof item.id !== 'string' ||
          typeof item.ordre !== 'number' ||
          !Number.isFinite(item.ordre) ||
          item.ordre < 1
        ) {
          return { status: 400, body: { error: 'Élément de réorganisation invalide' } };
        }
        const originalProduct = produits.find((p) => p.id === item.id);
        if (!originalProduct) {
          return { status: 400, body: { error: 'Produit introuvable lors de la réorganisation' } };
        }
        reorderedProducts.push({ ...originalProduct, ordre: Math.floor(item.ordre) });
      }
      produits = reorderedProducts;
    }

    if (action === 'delete') {
      if (!payload || typeof payload.id !== 'string' || !payload.id.trim()) {
        return { status: 400, body: { error: 'ID du produit manquant' } };
      }
      produits = produits.filter((p) => p.id !== payload.id);
    }

    await kv.set('boutique:produits', produits);
    return { status: 200, body: { success: true } };
  });
}
