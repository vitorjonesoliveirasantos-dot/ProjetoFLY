// GET /api/foto?sku=X — primeira foto do produto cadastrada no Olist.
// Descobre o link da foto uma vez (GET /produtos/{id}/anexos), guarda no banco e
// mantém a imagem em cache por 7 dias.
import { schema, token, api } from '../_lib/olist.js';

const SEMANA = 7 * 24 * 3600;
const vazio = () => new Response(null, { status: 404, headers: { 'cache-control': 'public, max-age=86400' } });

function primeiraUrl(d) {
  const lista = Array.isArray(d) ? d : (d?.itens || d?.anexos || []);
  for (const a of lista) {
    const u = typeof a === 'string' ? a : (a?.url || a?.link);
    if (u && /^https:\/\//.test(u)) return u;
  }
  return '';
}

export async function onRequestGet({ request, env, waitUntil }) {
  const sku = new URL(request.url).searchParams.get('sku') || '';
  if (!sku || sku.length > 40 || !env.DB) return vazio();

  const cache = caches.default;
  const chave = new Request(new URL('/api/foto?sku=' + encodeURIComponent(sku), request.url));
  const hit = await cache.match(chave);
  if (hit) return hit;

  await schema(env.DB);
  const p = await env.DB.prepare('SELECT id, img FROM produtos WHERE sku=? LIMIT 1').bind(sku).first();
  if (!p) return vazio();
  let url = p.img;
  if (url === null) {
    try {
      const tk = await token(env);
      if (!tk) return vazio();
      url = primeiraUrl(await api(env, tk, `/produtos/${p.id}/anexos`));
      await env.DB.prepare('UPDATE produtos SET img=? WHERE id=?').bind(url, p.id).run();
    } catch (e) {
      return vazio();
    }
  }
  if (!url) return vazio();

  const img = await fetch(url).catch(() => null);
  if (!img || !img.ok || !(img.headers.get('content-type') || '').startsWith('image/')) return vazio();
  const resp = new Response(img.body, {
    headers: { 'content-type': img.headers.get('content-type'), 'cache-control': `public, max-age=${SEMANA}` },
  });
  waitUntil(cache.put(chave, resp.clone()));
  return resp;
}
