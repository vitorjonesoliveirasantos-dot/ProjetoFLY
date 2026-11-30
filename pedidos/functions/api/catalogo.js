// GET /api/catalogo — peças com estoque e preço, direto do banco atualizado pelo Olist.
// Enquanto a primeira carga não termina, devolve o catalogo.json estático.
import { schema, getCfg } from '../_lib/olist.js';

export async function carregarCatalogo(env, request) {
  if (env.DB) {
    await schema(env.DB);
    if ((await getCfg(env.DB, 'carga_completa')) === '1') {
      const { results } = await env.DB.prepare(
        'SELECT sku s, nome n, preco p, estoque e, cat c, marca m, id FROM produtos WHERE estoque > 0 AND preco > 0 ORDER BY marca, nome'
      ).all();
      return { fonte: 'olist', itens: results.map(r => ({ ...r, e: Math.floor(r.e) })).filter(r => r.e > 0) };
    }
  }
  const itens = await fetch(new URL('/catalogo.json', request.url)).then(r => r.json());
  return { fonte: 'arquivo', itens };
}

export async function onRequestGet({ request, env, waitUntil }) {
  const cache = caches.default;
  const chave = new Request(new URL('/api/catalogo?v=1', request.url));
  const hit = await cache.match(chave);
  if (hit) return hit;
  const { fonte, itens } = await carregarCatalogo(env, request);
  const resp = new Response(JSON.stringify(itens), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60', 'x-fonte': fonte },
  });
  waitUntil(cache.put(chave, resp.clone()));
  return resp;
}
