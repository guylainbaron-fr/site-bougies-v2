import { kv } from './kv';
import type { Produit } from '../pages/api/gestion-produits';

export interface QuarterInfo {
  year: number;
  quarter: 1 | 2 | 3 | 4;
  periodKey: string;
}

export interface StoredQuarterPair {
  periodKey: string;
  productAId: string;
  productBId: string;
  speciesA: string;
  speciesB: string;
  createdAt: string;
}

export interface DuelCandidate {
  product: Produit;
  species: string;
  href: string;
}

export interface QuarterlyDuelData {
  quarterInfo: QuarterInfo;
  productA: DuelCandidate;
  productB: DuelCandidate;
  eligibleCount: number;
  speciesList: string[];
  kvPairKey: string;
  kvVoteAKey: string;
  kvVoteBKey: string;
}

export interface QuarterVoteResults {
  periodKey: string;
  votesA: number;
  votesB: number;
  perA: number;
  perB: number;
  total: number;
}

const KNOWN_SPECIES_RULES: Array<{ key: string; pattern: RegExp }> = [
  { key: 'cepe', pattern: /\bcepes?\b/ },
  { key: 'morille', pattern: /\bmorilles?\b/ },
  { key: 'amanite', pattern: /\bamanites?\b/ },
  { key: 'girolle', pattern: /\bgirolles?\b/ },
  { key: 'chanterelle', pattern: /\bchanterelles?\b/ },
  { key: 'trompette', pattern: /\btrompettes?\b/ },
  { key: 'bolet', pattern: /\bbolets?\b/ },
  { key: 'pied-de-mouton', pattern: /\bpieds?\s+de\s+mouton\b/ },
];

const GENERIC_SIZE_WORDS =
  /\b(bougies?|petites?|petits?|moyennes?|moyens?|grandes?|grands?|enormes?|geantes?|geants?|minis?|maxis?|duo|trio|famille|lot|coffret|modele|taille|format|parfumee?s?|de|du|des|la|le|les|en|au|aux|a)\b/g;

export function getQuarterKvKeys(periodKey: string) {
  return {
    pairKey: `duel_trimestre:${periodKey}:pair`,
    voteAKey: `duel_trimestre:${periodKey}:a`,
    voteBKey: `duel_trimestre:${periodKey}:b`,
  };
}

/**
 * Calcule le trimestre en cours sur le fuseau Europe/Paris (YYYY-T1 à YYYY-T4).
 */
export function getCurrentQuarter(date = new Date()): QuarterInfo {
  const parisDate = new Date(date.toLocaleString('en-US', { timeZone: 'Europe/Paris' }));
  const year = parisDate.getFullYear();
  const quarter = (Math.floor(parisDate.getMonth() / 3) + 1) as 1 | 2 | 3 | 4;
  return {
    year,
    quarter,
    periodKey: `${year}-T${quarter}`,
  };
}

export function normalizeLabel(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Déduit l'espèce d'une bougie à partir de son nom afin de ne jamais
 * opposer deux variantes/tailles d'une même espèce (ex: Cèpe vs Cèpe).
 */
export function getCandleSpecies(nom: string): string {
  const normalized = normalizeLabel(nom);

  for (const rule of KNOWN_SPECIES_RULES) {
    if (rule.pattern.test(normalized)) {
      return rule.key;
    }
  }

  const stripped = normalized
    .replace(GENERIC_SIZE_WORDS, ' ')
    .replace(/\b\d+\s*(g|gr|cm|mm|ml)?\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return stripped || normalized;
}

export function buildProductHref(product: Produit): string {
  return `/boutique#${encodeURIComponent(product.id)}`;
}

export function getEligibleCandles(rawProducts: unknown): Produit[] {
  if (!Array.isArray(rawProducts)) return [];

  return (rawProducts as Produit[])
    .filter((p) => {
      if (!p || typeof p.id !== 'string' || !p.id.trim()) return false;
      if (typeof p.nom !== 'string' || !p.nom.trim()) return false;
      if (typeof p.image !== 'string' || !p.image.trim()) return false;
      if (typeof p.categorie !== 'string') return false;
      if (p.categorie.trim().toLowerCase() !== 'bougies') return false;
      return Number(p.stock) > 0;
    })
    .sort((a, b) => {
      const orderDiff = (Number(a.ordre) || 0) - (Number(b.ordre) || 0);
      if (orderDiff !== 0) return orderDiff;
      return a.id.localeCompare(b.id);
    });
}

function getPreviousQuarterInfo(quarterInfo: QuarterInfo, stepsBack: number): QuarterInfo {
  const totalQuarters = quarterInfo.year * 4 + (quarterInfo.quarter - 1) - stepsBack;
  const year = Math.floor(totalQuarters / 4);
  const quarter = (((totalQuarters % 4) + 4) % 4) + 1;
  return {
    year,
    quarter: quarter as 1 | 2 | 3 | 4,
    periodKey: `${year}-T${quarter}`,
  };
}

function unorderedPairKey(a: string, b: string): string {
  return a < b ? `${a}::${b}` : `${b}::${a}`;
}

/**
 * Génère les duels d'espèces en rotation "tournoi" (circle method) pour éviter
 * qu'une même espèce revienne 3 trimestres de suite.
 */
function buildInterleavedMatchups(speciesKeys: string[]): Array<[string, string]> {
  const items: Array<string | null> = [...speciesKeys];
  if (items.length % 2 === 1) {
    items.push(null);
  }

  const n = items.length;
  const rounds = n - 1;
  const matchups: Array<[string, string]> = [];

  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < n / 2; i++) {
      const a = items[i];
      const b = items[n - 1 - i];
      if (a && b) {
        matchups.push([a, b]);
      }
    }
    const fixed = items[0];
    const last = items[n - 1];
    const middle = items.slice(1, n - 1);
    items.splice(0, n, fixed, last, ...middle);
  }

  return matchups;
}

interface PairCandidate {
  productA: Produit;
  productB: Produit;
  speciesA: string;
  speciesB: string;
}

function buildOrderedCandidates(
  eligible: Produit[],
  quarterInfo: QuarterInfo
): PairCandidate[] {
  const bySpecies = new Map<string, Produit[]>();

  for (const product of eligible) {
    const species = getCandleSpecies(product.nom);
    const list = bySpecies.get(species);
    if (list) {
      list.push(product);
    } else {
      bySpecies.set(species, [product]);
    }
  }

  const speciesKeys = Array.from(bySpecies.keys());
  if (speciesKeys.length < 2) {
    return [];
  }

  const matchups = buildInterleavedMatchups(speciesKeys);
  const lists = Array.from(bySpecies.values());
  const maxVariants = Math.max(...lists.map((l) => l.length));
  const totalSlots = matchups.length * maxVariants * Math.max(2, maxVariants);
  const quarterIndex = quarterInfo.year * 4 + (quarterInfo.quarter - 1);

  const candidates: PairCandidate[] = [];
  const seenPairs = new Set<string>();

  for (let step = 0; step < totalSlots; step++) {
    const idx = quarterIndex + step;
    const [speciesA, speciesB] = matchups[idx % matchups.length];
    const cycle = Math.floor(idx / matchups.length);

    const listA = bySpecies.get(speciesA)!;
    const listB = bySpecies.get(speciesB)!;

    const productA = listA[cycle % listA.length];
    const productB = listB[(cycle + Math.floor(cycle / Math.max(1, listA.length))) % listB.length];

    const key = unorderedPairKey(productA.id, productB.id);
    if (!seenPairs.has(key)) {
      seenPairs.add(key);
      candidates.push({ productA, productB, speciesA, speciesB });
    }
  }

  return candidates;
}

async function fetchRecentStoredPairs(quarterInfo: QuarterInfo, lookback = 4): Promise<StoredQuarterPair[]> {
  try {
    const keys = Array.from({ length: lookback }, (_, i) =>
      getQuarterKvKeys(getPreviousQuarterInfo(quarterInfo, i + 1).periodKey).pairKey
    );
    const results = await kv.mget<Array<StoredQuarterPair | null>>(...keys);
    return (Array.isArray(results) ? results : []).filter(
      (item): item is StoredQuarterPair =>
        Boolean(item && typeof item.productAId === 'string' && typeof item.productBId === 'string')
    );
  } catch (err) {
    console.warn('Lecture historique duels trimestriels KV impossible:', err);
    return [];
  }
}

function pickBestCandidate(
  candidates: PairCandidate[],
  recentPairs: StoredQuarterPair[]
): PairCandidate | null {
  if (candidates.length === 0) return null;
  if (recentPairs.length === 0) return candidates[0];

  const prev1 = recentPairs[0];
  const prev1Products = new Set([prev1.productAId, prev1.productBId]);
  const prev1Species = new Set([prev1.speciesA, prev1.speciesB]);
  const prev1ProductPairKey = unorderedPairKey(prev1.productAId, prev1.productBId);

  const recentProductPairs = new Set(
    recentPairs.map((p) => unorderedPairKey(p.productAId, p.productBId))
  );
  const recent2SpeciesPairs = new Set(
    recentPairs.slice(0, 2).map((p) => unorderedPairKey(p.speciesA, p.speciesB))
  );
  const recent4SpeciesPairs = new Set(
    recentPairs.map((p) => unorderedPairKey(p.speciesA, p.speciesB))
  );

  // Palier 1 : aucune espèce vue au trimestre précédent + duel inédit sur les 4 derniers trimestres
  const tier1 = candidates.find((c) => {
    const pKey = unorderedPairKey(c.productA.id, c.productB.id);
    const sKey = unorderedPairKey(c.speciesA, c.speciesB);
    return (
      !prev1Species.has(c.speciesA) &&
      !prev1Species.has(c.speciesB) &&
      !recentProductPairs.has(pKey) &&
      !recent4SpeciesPairs.has(sKey)
    );
  });
  if (tier1) return tier1;

  // Palier 2 : duo de produits inédit sur 4 trimestres + duo d'espèces différent des 2 derniers trimestres
  const tier2 = candidates.find((c) => {
    const pKey = unorderedPairKey(c.productA.id, c.productB.id);
    const sKey = unorderedPairKey(c.speciesA, c.speciesB);
    return !recentProductPairs.has(pKey) && !recent2SpeciesPairs.has(sKey);
  });
  if (tier2) return tier2;

  // Palier 3 : aucun produit vu au trimestre précédent + duo de produits inédit sur 4 trimestres
  const tier3 = candidates.find((c) => {
    const pKey = unorderedPairKey(c.productA.id, c.productB.id);
    return (
      !prev1Products.has(c.productA.id) &&
      !prev1Products.has(c.productB.id) &&
      !recentProductPairs.has(pKey)
    );
  });
  if (tier3) return tier3;

  // Palier 4 : au minimum, jamais exactement le même duel que le trimestre précédent
  const tier4 = candidates.find(
    (c) => unorderedPairKey(c.productA.id, c.productB.id) !== prev1ProductPairKey
  );
  return tier4 ?? candidates[0];
}

async function selectQuarterPairWithHistory(
  eligible: Produit[],
  quarterInfo: QuarterInfo
): Promise<PairCandidate | null> {
  const candidates = buildOrderedCandidates(eligible, quarterInfo);
  if (candidates.length === 0) return null;

  const recentPairs = await fetchRecentStoredPairs(quarterInfo, 4);
  return pickBestCandidate(candidates, recentPairs);
}

/**
 * Retourne le duel de bougies du trimestre en cours.
 * La paire sélectionnée est persistée en KV pour rester stable durant tout le trimestre,
 * tout en se re-sélectionnant si l'un des produits disparaît ou passe hors stock.
 */
export async function resolveQuarterlyCandleDuel(
  quarterInfo: QuarterInfo = getCurrentQuarter()
): Promise<{
  duel: QuarterlyDuelData | null;
  eligibleCount: number;
  speciesList: string[];
}> {
  const rawProducts = await kv.get('boutique:produits');
  const eligible = getEligibleCandles(rawProducts);
  const speciesList = Array.from(new Set(eligible.map((p) => getCandleSpecies(p.nom))));
  const { pairKey, voteAKey, voteBKey } = getQuarterKvKeys(quarterInfo.periodKey);

  if (eligible.length < 2 || speciesList.length < 2) {
    return {
      duel: null,
      eligibleCount: eligible.length,
      speciesList,
    };
  }

  let productA: Produit | undefined;
  let productB: Produit | undefined;
  let speciesA = '';
  let speciesB = '';

  try {
    const storedPair = await kv.get<StoredQuarterPair>(pairKey);
    if (storedPair && storedPair.productAId && storedPair.productBId) {
      const candidateA = eligible.find((p) => p.id === storedPair.productAId);
      const candidateB = eligible.find((p) => p.id === storedPair.productBId);

      if (candidateA && candidateB && candidateA.id !== candidateB.id) {
        const spA = getCandleSpecies(candidateA.nom);
        const spB = getCandleSpecies(candidateB.nom);
        if (spA !== spB) {
          productA = candidateA;
          productB = candidateB;
          speciesA = spA;
          speciesB = spB;
        }
      }
    }
  } catch (err) {
    console.warn('Lecture paire duel trimestriel KV impossible:', err);
  }

  if (!productA || !productB) {
    const selected = await selectQuarterPairWithHistory(eligible, quarterInfo);
    if (!selected) {
      return {
        duel: null,
        eligibleCount: eligible.length,
        speciesList,
      };
    }

    productA = selected.productA;
    productB = selected.productB;
    speciesA = selected.speciesA;
    speciesB = selected.speciesB;

    const payload: StoredQuarterPair = {
      periodKey: quarterInfo.periodKey,
      productAId: productA.id,
      productBId: productB.id,
      speciesA,
      speciesB,
      createdAt: new Date().toISOString(),
    };

    try {
      await kv.set(pairKey, payload);
    } catch (err) {
      console.warn('Sauvegarde paire duel trimestriel KV impossible:', err);
    }
  }

  return {
    duel: {
      quarterInfo,
      productA: {
        product: productA,
        species: speciesA,
        href: buildProductHref(productA),
      },
      productB: {
        product: productB,
        species: speciesB,
        href: buildProductHref(productB),
      },
      eligibleCount: eligible.length,
      speciesList,
      kvPairKey: pairKey,
      kvVoteAKey: voteAKey,
      kvVoteBKey: voteBKey,
    },
    eligibleCount: eligible.length,
    speciesList,
  };
}

export async function getQuarterVoteResults(periodKey: string): Promise<QuarterVoteResults> {
  const { voteAKey, voteBKey } = getQuarterKvKeys(periodKey);
  const results = await kv.mget<Array<string | number | null>>(voteAKey, voteBKey);

  const votesA = parseInt(String(results?.[0] ?? '0'), 10) || 0;
  const votesB = parseInt(String(results?.[1] ?? '0'), 10) || 0;
  const total = votesA + votesB;

  const perA = total > 0 ? Math.round((votesA / total) * 100) : 0;
  const perB = total > 0 ? 100 - perA : 0;

  return {
    periodKey,
    votesA,
    votesB,
    perA,
    perB,
    total,
  };
}
