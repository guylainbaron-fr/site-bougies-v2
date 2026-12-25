import type { APIRoute } from "astro";

export const prerender = false;

const JSON_NO_STORE = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};

export const POST: APIRoute = async ({ request }) => {
  try {
    const url = new URL(request.url);
    const siteUrl = `${url.protocol}//${url.host}`;
    const body = await request.text();

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    const auth = request.headers.get("authorization");
    if (auth) {
      headers["Authorization"] = auth;
    }

    const apiResponse = await fetch(`${siteUrl}/api/gestion-produits`, {
      method: "POST",
      headers,
      body,
    });

    const text = await apiResponse.text();
    return new Response(text, {
      status: apiResponse.status,
      headers: JSON_NO_STORE,
    });
  } catch (e) {
    console.error("Erreur Proxy Admin:", e);
    return new Response(
      JSON.stringify({ error: "Erreur du proxy admin" }),
      { status: 500, headers: JSON_NO_STORE }
    );
  }
};