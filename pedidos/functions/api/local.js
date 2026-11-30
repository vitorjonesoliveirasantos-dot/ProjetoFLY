// GET /api/local?key=ADMIN_KEY&q=texto — busca produtos por localização no estoque
// (ou por SKU/nome). Sem q, devolve tudo ordenado por localização.
import { schema, adminOk } from '../_lib/olist.js';

export async function onRequestGet({ request, env }) {
  const u = new URL(request.url);
  if (!adminOk(env, u.searchParams.get('key'))) return Response.json({ erro: 'senha' }, { status: 401 });
  await schema(env.DB);
  if (u.searchParams.has('lista')) {
    const { results } = await env.DB.prepare(`SELECT local, COUNT(*) n, SUM(estoque > 0) com FROM produtos
      WHERE local IS NOT NULL AND local<>'' GROUP BY local ORDER BY local`).all();
    const semLocal = await env.DB.prepare(`SELECT COUNT(*) n FROM produtos WHERE local IS NULL OR local=''`).first('n');
    return Response.json({ locais: results, semLocal }, { headers: { 'cache-control': 'no-store' } });
  }
  const exato = u.searchParams.get('local');
  if (exato !== null) {
    const { results } = await env.DB.prepare(`SELECT sku, nome, estoque, local FROM produtos WHERE local=? ORDER BY nome`).bind(exato).all();
    return Response.json({ itens: results, semLocal: null }, { headers: { 'cache-control': 'no-store' } });
  }
  const q = (u.searchParams.get('q') || '').trim();
  const like = '%' + q + '%';
  const { results } = q
    ? await env.DB.prepare(`SELECT sku, nome, estoque, local FROM produtos WHERE local LIKE ?1 OR sku LIKE ?1 OR nome LIKE ?1
        ORDER BY (local IS NULL OR local=''), local, nome LIMIT 2000`).bind(like).all()
    : await env.DB.prepare(`SELECT sku, nome, estoque, local FROM produtos ORDER BY (local IS NULL OR local=''), local, nome`).all();
  const semLocal = await env.DB.prepare(`SELECT COUNT(*) n FROM produtos WHERE local IS NULL OR local=''`).first('n');
  return Response.json({ itens: results, semLocal }, { headers: { 'cache-control': 'no-store' } });
}
