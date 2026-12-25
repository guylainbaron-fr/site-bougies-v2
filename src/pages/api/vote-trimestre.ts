import type { APIRoute } from 'astro';
import { kv } from '../../lib/kv';
import {
  getCurrentQuarter,
  getQuarterKvKeys,
  getQuarterVoteResults,
  resolveQuarterlyCandleDuel,
} from '../../lib/duel-trimestriel';

export const prerender = false;

const QUARTER_REGEX = /^\d{4}-T[1-4]$/;
const VOTE_COOLDOWN_SECONDS = 30;

const NO_CACHE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

function getClientIp(request: Request): string {
  const rawIp =
    request.headers.get('x-real-ip') ||
    request.headers.get('x-forwarded-for') ||
    'unknown';
  return rawIp.split(',')[0].trim().slice(0, 64) || 'unknown';
}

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

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = await request.json().catch(() => null);
    const choice = body?.choice;
    const clientQuarter = typeof body?.quarter === 'string' ? body.quarter.trim() : undefined;

    if (choice !== 'a' && choice !== 'b') {
      return new Response(JSON.stringify({ error: 'Choix invalide.' }), {
        status: 400,
        headers: NO_CACHE_HEADERS,
      });
    }

    const quarterInfo = getCurrentQuarter();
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

    // Anti-spam léger : 1 vote / 30s par IP et par trimestre
    const ip = getClientIp(request);
    const rateLimitKey = `vote_rate:${quarterInfo.periodKey}:${ip}`;
    try {
      const alreadyVotedRecently = await kv.get(rateLimitKey);
      if (alreadyVotedRecently) {
        return new Response(
          JSON.stringify({ error: 'Tu as déjà voté récemment, réessaie dans quelques instants.' }),
          { status: 429, headers: NO_CACHE_HEADERS }
        );
      }
      await kv.set(rateLimitKey, '1', { ex: VOTE_COOLDOWN_SECONDS });
    } catch (rateError) {
      console.warn('Vote rate-limit KV indisponible, poursuite du vote:', rateError);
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