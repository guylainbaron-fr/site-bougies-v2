import type { APIRoute } from 'astro';
import { kv } from '../../lib/kv';
import {
  getCurrentQuarter,
  getQuarterKvKeys,
  getQuarterVoteResults,
  resolveQuarterlyCandleDuel,
} from '../../lib/duel-trimestriel';
import { checkRateLimit, getClientIp, isSameOrigin } from '../../lib/security';

export const prerender = false;

const QUARTER_REGEX = /^\d{4}-T[1-4]$/;

const NO_CACHE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

export const GET: APIRoute = async ({ url }) => {
  try {
    const requestedQuarter = url.searchParams.get('quarter');
    const periodKey =
      requestedQuarter && QUARTER_REGEX.test(requestedQuarter)
        ? requestedQuarter
        : getCurrentQuarter().periodKey;

    const results = await getQuarterVoteResults(periodKey);
    return new Response(JSON.stringify(results), {
      status: 200,
      headers: NO_CACHE_HEADERS,
    });
  } catch (error) {
    console.error('Erreur GET /api/vote-trimestre:', error);
    return new Response(JSON.stringify({ error: 'Impossible de charger les scores du trimestre.' }), {
      status: 500,
      headers: NO_CACHE_HEADERS,
    });
  }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  try {
    const reqUrl = new URL(request.url);
    if (!isSameOrigin(request, reqUrl)) {
      return new Response(JSON.stringify({ error: 'Origine non autorisée.' }), {
        status: 403,
        headers: NO_CACHE_HEADERS,
      });
    }

    const quarterInfo = getCurrentQuarter();
    const ip = getClientIp(request, clientAddress);

    // Anti-spam / anti-bourrage d'urnes (max 3 votes par IP et par trimestre)
    const { allowed } = await checkRateLimit(
      `rate_limit_vote:${quarterInfo.periodKey}:${ip}`,
      3,
      60 * 60 * 24
    );
    if (!allowed) {
      return new Response(JSON.stringify({ error: 'Vous avez déjà voté pour ce trimestre.' }), {
        status: 429,
        headers: NO_CACHE_HEADERS,
      });
    }

    const body = await request.json().catch(() => null);
    const choice = body?.choice;
    const clientQuarter = typeof body?.quarter === 'string' ? body.quarter.trim() : undefined;

    if (choice !== 'a' && choice !== 'b') {
      return new Response(JSON.stringify({ error: 'Choix invalide.' }), {
        status: 400,
        headers: NO_CACHE_HEADERS,
      });
    }

    if (clientQuarter && clientQuarter !== quarterInfo.periodKey) {
      return new Response(
        JSON.stringify({
          error: 'Le trimestre a changé, veuillez actualiser la page.',
          currentQuarter: quarterInfo.periodKey,
        }),
        { status: 409, headers: NO_CACHE_HEADERS }
      );
    }

    const { duel } = await resolveQuarterlyCandleDuel(quarterInfo);
    if (!duel) {
      return new Response(
        JSON.stringify({ error: 'Aucun duel de bougies actif pour ce trimestre.' }),
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    const { voteAKey, voteBKey } = getQuarterKvKeys(quarterInfo.periodKey);
    const targetKey = choice === 'a' ? voteAKey : voteBKey;
    await kv.incr(targetKey);

    const results = await getQuarterVoteResults(quarterInfo.periodKey);
    return new Response(JSON.stringify(results), {
      status: 200,
      headers: NO_CACHE_HEADERS,
    });
  } catch (error) {
    console.error('Erreur POST /api/vote-trimestre:', error);
    return new Response(JSON.stringify({ error: 'Erreur lors de l’enregistrement du vote.' }), {
      status: 500,
      headers: NO_CACHE_HEADERS,
    });
  }
};
