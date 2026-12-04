// Personalizador do copo 1200 ml (/copo/).
// POST /api/copo                         — salva a personalização e devolve o código FLY-XXXX (público)
// GET  /api/copo?codigo=FLY-XXXX&f=previa — imagem da prévia (público, só quem tem o código)
// GET  /api/copo?key=ADMIN_KEY&lista=1   — últimas personalizações (painel /copo-admin.html)
// GET  /api/copo?key=ADMIN_KEY&codigo=FLY-XXXX&f=svg — arquivo para o LightBurn

import { adminOk } from '../_lib/olist.js';

const CORES = ['Branco', 'Preto', 'Cinza', 'Azul Claro', 'Verde Água', 'Rosa Claro', 'Pink', 'Vermelho'];
const FONTES = ['01', '02', '03', '04', '05', '06', '07', '08'];
const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

let pronto = false;
async function tabela(db) {
  if (pronto) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS copo (
    codigo TEXT PRIMARY KEY, criado TEXT, cor TEXT, fonte TEXT, nome TEXT, coracao INTEGER,
    mm TEXT, svg TEXT, previa TEXT)`).run();
  pronto = true;
}

const json = (o, s = 200) => new Response(JSON.stringify(o), {
  status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

function novoCodigo() {
  const b = crypto.getRandomValues(new Uint8Array(4));
  return 'FLY-' + [...b].map(x => LETRAS[x % LETRAS.length]).join('');
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ erro: 'Servidor sem banco.' }, 500);
  if (Number(request.headers.get('content-length') || 0) > 600000) return json({ erro: 'Arquivo grande demais.' }, 413);
  let b;
  try { b = await request.json(); } catch { return json({ erro: 'Dados inválidos.' }, 400); }

  const nome = String(b.nome ?? '').replace(/[^A-Za-zÀ-ÿ'\- ]/g, '').replace(/\s{2,}/g, ' ').trim().slice(0, 14);
  const cor = CORES.includes(b.cor) ? b.cor : null;
  const fonte = FONTES.includes(b.fonte) ? b.fonte : null;
  const svg = String(b.svg ?? '');
  const previa = String(b.previa ?? '');
  const mm = String(b.mm ?? '').replace(/[^\d. x]/g, '').slice(0, 30);
  if (nome.length < 2 || !cor || !fonte) return json({ erro: 'Confira o nome, a cor e a letra.' }, 400);
  if (!/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]*><path d="[MLQCZ0-9.\- ]+" fill="#000"\/><\/svg>$/.test(svg) || svg.length > 300000)
    return json({ erro: 'Arquivo de gravação inválido.' }, 400);
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(previa) || previa.length > 450000)
    return json({ erro: 'Prévia inválida.' }, 400);

  await tabela(env.DB);
  const criado = new Date().toISOString();
  for (let i = 0; i < 5; i++) {
    const codigo = novoCodigo();
    const r = await env.DB.prepare(
      `INSERT OR IGNORE INTO copo (codigo, criado, cor, fonte, nome, coracao, mm, svg, previa) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)`
    ).bind(codigo, criado, cor, fonte, nome, b.coracao ? 1 : 0, mm, svg, previa).run();
    if (r.meta && r.meta.changes) return json({ codigo });
  }
  return json({ erro: 'Não deu para gerar o código.' }, 500);
}

export async function onRequestGet({ request, env }) {
  if (!env.DB) return json({ erro: 'Servidor sem banco.' }, 500);
  const u = new URL(request.url);
  const codigo = String(u.searchParams.get('codigo') || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
  const f = u.searchParams.get('f');
  const admin = adminOk(env, u.searchParams.get('key'));
  await tabela(env.DB);

  if (codigo && f === 'previa') {
    const r = await env.DB.prepare(`SELECT previa FROM copo WHERE codigo=?1`).bind(codigo).first();
    if (!r) return new Response('Código não encontrado', { status: 404 });
    const bin = Uint8Array.from(atob(r.previa.split(',')[1]), c => c.charCodeAt(0));
    return new Response(bin, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' } });
  }
  if (!admin) return json({ erro: 'senha' }, 401);

  if (codigo && f === 'svg') {
    const r = await env.DB.prepare(`SELECT * FROM copo WHERE codigo=?1`).bind(codigo).first();
    if (!r) return new Response('Código não encontrado', { status: 404 });
    const nomeArq = `${r.codigo}-${r.nome.replace(/\s+/g, '_')}-letra${r.fonte}.svg`;
    const head = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- ${r.codigo} | ${r.cor} | letra ${r.fonte}${r.coracao ? ' com coração' : ''} | ${r.mm} mm -->\n`;
    return new Response(head + r.svg, {
      headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'content-disposition': `attachment; filename="${encodeURIComponent(nomeArq)}"` },
    });
  }
  if (codigo) {
    const r = await env.DB.prepare(`SELECT codigo, criado, cor, fonte, nome, coracao, mm FROM copo WHERE codigo=?1`).bind(codigo).first();
    return r ? json({ itens: [r] }) : json({ itens: [] });
  }
  const { results } = await env.DB.prepare(
    `SELECT codigo, criado, cor, fonte, nome, coracao, mm FROM copo ORDER BY criado DESC LIMIT 60`).all();
  return json({ itens: results || [] });
}
