// GET /api/config — diz ao site o que está ligado (fotos, número do WhatsApp).
export function onRequestGet({ env }) {
  return new Response(JSON.stringify({
    fotos: Boolean(env.FLY_API_URL && env.FLY_CONNECTOR_KEY),
    whats: env.WHATSAPP || null,
  }), { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=300' } });
}
