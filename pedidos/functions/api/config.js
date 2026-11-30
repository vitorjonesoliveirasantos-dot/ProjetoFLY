// GET /api/config — diz ao site o que está ligado (fotos, número do WhatsApp).
import { schema, getCfg } from '../_lib/olist.js';

export async function onRequestGet({ env }) {
  let fotos = false;
  if (env.DB) {
    await schema(env.DB);
    fotos = Boolean(await getCfg(env.DB, 'token'));
  }
  return new Response(JSON.stringify({ fotos, whats: env.WHATSAPP || null }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'max-age=300' },
  });
}
