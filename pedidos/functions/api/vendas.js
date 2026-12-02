// Painel de vendas (só leitura no Olist).
//
// POST /api/vendas — um "passo" da cópia dos pedidos de venda do Olist para o banco.
//   Chamado a cada minuto pelo Worker agendado (cron/worker.js), junto com o /api/sync.
//   Cada passo: lista os pedidos de hoje e de ontem (até 3 páginas) e lê o detalhe
//   (itens) de até 8 pedidos novos ou alterados, devagar, para não brigar com o
//   limite do Olist que o estoque também usa.
//
// GET /api/vendas?key=ADMIN_KEY&de=AAAA-MM-DD&ate=AAAA-MM-DD — resumo para o /painel.html:
//   total, quantidade de pedidos, ticket médio, vendas por canal e produtos mais vendidos.

import { schema, getCfg, setCfg, token, api, adminOk } from '../_lib/olist.js';

const DETALHES_POR_PASSO = 8;
const CANCELADO = new Set(['2', 'cancelado', 'cancelada']);

function json(o, s = 200) {
  return new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

let tabelas = false;
async function schemaVendas(db) {
  if (tabelas) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS vendas (
      id INTEGER PRIMARY KEY, numero TEXT, data TEXT, canal TEXT, situacao TEXT,
      valor REAL, atu TEXT, det INTEGER DEFAULT 0)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS vendas_data ON vendas(data)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS vendas_itens (
      pedido INTEGER, sku TEXT, nome TEXT, qtd REAL, valor REAL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS vendas_itens_pedido ON vendas_itens(pedido)`),
  ]);
  tabelas = true;
}

// Data de hoje em São Paulo (AAAA-MM-DD), com deslocamento em dias.
export function diaSP(desloc = 0, agora = Date.now()) {
  return new Date(agora - 3 * 3600 * 1000 + desloc * 86400 * 1000).toISOString().slice(0, 10);
}

// Nome do canal: loja integrada (Mercado Livre, Shopee, Nuvemshop...) ou Balcão.
export function canalDe(p) {
  const e = p.ecommerce || {};
  const nome = String(e.nome || e.canal || p.canal || p.origem || '').trim();
  if (!nome) return 'Balcão';
  const l = nome.toLowerCase();
  if (l.includes('mercado')) return 'Mercado Livre';
  if (l.includes('shopee')) return 'Shopee';
  if (l.includes('tiktok')) return 'TikTok Shop';
  if (l.includes('amazon')) return 'Amazon';
  if (l.includes('nuvem') || l.includes('site')) return 'Site';
  if (l.includes('pdv') || l.includes('balc')) return 'Balcão';
  return nome;
}

function dataDe(p) {
  return String(p.data || p.dataPedido || p.dataCriacao || '').slice(0, 10);
}
function valorDe(p) {
  return Number(p.valor ?? p.valorTotalPedido ?? p.total ?? p.totalPedido ?? 0) || 0;
}

export async function onRequestPost(ctx) {
  try { return await passo(ctx); }
  catch (e) { return json({ ok: false, erro: 'falha: ' + String((e && e.message) || e).slice(0, 200) }, 500); }
}

async function passo({ env }) {
  if (!env.DB) return json({ erro: 'sem banco' }, 500);
  await schema(env.DB);
  await schemaVendas(env.DB);
  const agora = Date.now();

  // Trava própria: um passo a cada 50 s.
  const trava = await env.DB.prepare(
    `INSERT INTO config (k,v) VALUES ('vendas_passo', ?1) ON CONFLICT(k) DO UPDATE SET v=?1 WHERE CAST(config.v AS INTEGER) < ?2`
  ).bind(String(agora), agora - Number(env.TRAVA_MS ?? 50000)).run();
  if (!trava.meta.changes) return json({ ok: true, pulado: true });

  try {
    const tk = await token(env);
    if (!tk) return json({ ok: false, erro: 'Olist não conectado' });
    const de = diaSP(-1, agora), ate = diaSP(0, agora);

    // 1) Lista dos pedidos de ontem e hoje.
    let lidos = 0;
    for (let pag = 0; pag < 3; pag++) {
      const d = await api(env, tk, `/pedidos?dataInicial=${de}&dataFinal=${ate}&limit=100&offset=${pag * 100}`);
      const itens = (d && d.itens) || [];
      // Só grava pedido novo ou alterado (o plano grátis do D1 limita as gravações por dia).
      const ids = itens.map(p => Number(p.id)).filter(Boolean);
      const atuais = new Map();
      for (let i = 0; i < ids.length; i += 90) {
        const lote = ids.slice(i, i + 90);
        const { results } = await env.DB.prepare(`SELECT id, data, canal, situacao, valor, atu FROM vendas WHERE id IN (${lote.map(() => '?').join(',')})`).bind(...lote).all();
        for (const r of results) atuais.set(r.id, r);
      }
      const stmts = [];
      for (const p of itens) {
        const novo = { data: dataDe(p), canal: canalDe(p), situacao: String(p.situacao ?? ''), valor: valorDe(p), atu: String(p.dataAtualizacao || p.dataAlteracao || '') };
        const a = atuais.get(Number(p.id));
        if (a && a.data === novo.data && a.situacao === novo.situacao && a.atu === novo.atu) continue;
        stmts.push(env.DB.prepare(
          `INSERT INTO vendas (id, numero, data, canal, situacao, valor, atu, det) VALUES (?,?,?,?,?,?,?,0)
           ON CONFLICT(id) DO UPDATE SET numero=excluded.numero, data=excluded.data, situacao=excluded.situacao,
           valor=CASE WHEN excluded.valor>0 THEN excluded.valor ELSE vendas.valor END,
           det=CASE WHEN vendas.atu IS excluded.atu THEN vendas.det ELSE 0 END, atu=excluded.atu`
        ).bind(p.id, String(p.numeroPedido ?? p.numero ?? ''), novo.data, novo.canal, novo.situacao, novo.valor, novo.atu));
      }
      if (stmts.length) await env.DB.batch(stmts);
      lidos += itens.length;
      if (itens.length < 100) break;
    }

    // 2) Itens dos pedidos que ainda não foram lidos (ou mudaram).
    const { results } = await env.DB.prepare(
      `SELECT id FROM vendas WHERE det=0 AND data>=? ORDER BY id DESC LIMIT ?`).bind(de, DETALHES_POR_PASSO).all();
    let detalhes = 0, pausa = '';
    for (const r of results) {
      if (detalhes) await new Promise(ok => setTimeout(ok, 1500));
      let p;
      try { p = await api(env, tk, `/pedidos/${r.id}`); }
      catch (e) { if (e.limite) { pausa = 'limite do Olist'; break; } throw e; }
      const stmts = [env.DB.prepare('DELETE FROM vendas_itens WHERE pedido=?').bind(r.id)];
      for (const it of (p && p.itens) || []) {
        const pr = it.produto || {};
        const qtd = Number(it.quantidade) || 0;
        const unit = Number(it.valorUnitario ?? it.valor ?? 0) || 0;
        stmts.push(env.DB.prepare('INSERT INTO vendas_itens (pedido, sku, nome, qtd, valor) VALUES (?,?,?,?,?)')
          .bind(r.id, String(pr.sku || pr.codigo || it.sku || '').trim(), String(pr.descricao || it.descricao || '').trim(), qtd, qtd * unit));
      }
      stmts.push(env.DB.prepare('UPDATE vendas SET det=1 WHERE id=?').bind(r.id));
      if (p) {
        const v = valorDe(p);
        if (v) stmts.push(env.DB.prepare('UPDATE vendas SET valor=?, canal=? WHERE id=?').bind(v, canalDe(p), r.id));
      }
      await env.DB.batch(stmts);
      detalhes++;
    }
    if (await getCfg(env.DB, 'vendas_erro')) await setCfg(env.DB, 'vendas_erro', '');
    return json({ ok: true, pedidos: lidos, detalhes, pausa: pausa || undefined });
  } catch (e) {
    await setCfg(env.DB, 'vendas_erro', new Date().toISOString() + ' ' + String(e.message || e)).catch(() => {});
    return json({ ok: false, erro: String(e.message || e) }, e.limite ? 429 : 500);
  }
}

export async function onRequestGet({ request, env }) {
  const u = new URL(request.url);
  if (!adminOk(env, u.searchParams.get('key'))) return json({ erro: 'senha' }, 401);
  await schema(env.DB);
  await schemaVendas(env.DB);
  const ok = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  const ate = ok(u.searchParams.get('ate')) ? u.searchParams.get('ate') : diaSP(0);
  const de = ok(u.searchParams.get('de')) ? u.searchParams.get('de') : ate;
  const filtro = `data BETWEEN ?1 AND ?2 AND lower(situacao) NOT IN (${[...CANCELADO].map(c => `'${c}'`).join(',')})`;

  const [tot, canais, top, pend, passo, erro] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) pedidos, COALESCE(SUM(valor),0) total FROM vendas WHERE ${filtro}`).bind(de, ate).first(),
    env.DB.prepare(`SELECT canal, COUNT(*) pedidos, COALESCE(SUM(valor),0) total FROM vendas WHERE ${filtro}
      GROUP BY canal ORDER BY total DESC`).bind(de, ate).all(),
    env.DB.prepare(`SELECT i.sku, MAX(i.nome) nome, SUM(i.qtd) qtd, SUM(i.valor) total FROM vendas_itens i
      JOIN vendas v ON v.id=i.pedido WHERE ${filtro.replace(/\b(data|situacao)\b/g, 'v.$1')}
      GROUP BY CASE WHEN i.sku<>'' THEN i.sku ELSE i.nome END ORDER BY qtd DESC, total DESC LIMIT 10`).bind(de, ate).all(),
    env.DB.prepare(`SELECT COUNT(*) n FROM vendas WHERE det=0 AND ${filtro}`).bind(de, ate).first('n'),
    getCfg(env.DB, 'vendas_passo'),
    getCfg(env.DB, 'vendas_erro'),
  ]);
  return json({
    de, ate,
    pedidos: tot.pedidos, total: tot.total, ticket: tot.pedidos ? tot.total / tot.pedidos : 0,
    canais: canais.results, top: top.results,
    itensPendentes: pend, atualizado: passo ? new Date(Number(passo)).toISOString() : null, erro: erro || null,
  });
}
