// GET /api/custo?key=ADMIN_KEY&skus=A1,B2 — consulta no Olist (só leitura) o preço de venda e o custo
// de até 10 SKUs por vez. Usado para conferir margem antes de mexer em preço ou promoção.
import { schema, adminOk, token, api } from '../_lib/olist.js';

const espera = ms => new Promise(r => setTimeout(r, ms));

export async function onRequestGet({ request, env }) {
  const u = new URL(request.url);
  if (!adminOk(env, u.searchParams.get('key'))) return Response.json({ erro: 'senha' }, { status: 401 });
  await schema(env.DB);
  const skus = (u.searchParams.get('skus') || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 10);
  const tk = await token(env);
  if (!tk) return Response.json({ erro: 'sem token do Olist' }, { status: 500 });
  const out = [];
  for (const sku of skus) {
    const p = await env.DB.prepare(`SELECT id, sku, nome FROM produtos WHERE lower(sku)=lower(?)`).bind(sku).first();
    if (!p) { out.push({ sku, erro: 'SKU não encontrado' }); continue; }
    try {
      const d = await api(env, tk, '/produtos/' + p.id);
      const pr = (d && d.precos) || {};
      out.push({ sku: p.sku, nome: p.nome, preco: pr.preco, custo: pr.precoCusto, custoMedio: pr.precoCustoMedio });
    } catch (e) {
      out.push({ sku, erro: e.limite ? 'limite do Olist, tente de novo' : String(e.message) });
      if (e.limite) break;
    }
    await espera(1500);
  }
  return Response.json({ itens: out }, { headers: { 'cache-control': 'no-store' } });
}
