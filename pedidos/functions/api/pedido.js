// POST /api/pedido — recebe o pedido do site, confere preços e estoque no catálogo,
// grava na planilha (Apps Script) e devolve a mensagem pronta para o WhatsApp.
//
// Variáveis no Cloudflare (Settings → Variables and Secrets):
//   SHEETS_URL   URL do Web App do Apps Script (apps-script/Pedidos.gs)
//   SHEETS_KEY   chave secreta combinada com o Apps Script (texto aleatório longo)
//   WHATSAPP     número da loja com DDI, só dígitos (ex.: 5515996949007)

import { carregarCatalogo } from './catalogo.js';
import { schema, acharCliente, acharClienteOlist } from '../_lib/olist.js';

const brl = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const limpa = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return json({ erro: 'Pedido inválido.' }, 400); }

  const nome = limpa(body.nome, 80);
  const fone = limpa(body.fone, 30).replace(/[^\d()+\- ]/g, '');
  const entrega = body.entrega === 'Motoboy' ? 'Motoboy' : 'Retirar na loja';
  const endereco = entrega === 'Motoboy' ? limpa(body.endereco, 200) : '';
  const pagamentos = ['PIX', 'Dinheiro', 'Cartão de débito', 'Cartão de crédito'];
  const pagamento = pagamentos.includes(body.pagamento) ? body.pagamento : 'PIX';
  const obs = limpa(body.obs, 300);

  if (!nome || fone.replace(/\D/g, '').length < 10) return json({ erro: 'Confira seu nome e WhatsApp com DDD.' }, 400);
  if (entrega === 'Motoboy' && endereco.length < 5) return json({ erro: 'Informe o endereço de entrega.' }, 400);
  if (!Array.isArray(body.itens) || !body.itens.length || body.itens.length > 80) return json({ erro: 'Sua comanda está vazia.' }, 400);

  // Preço e estoque vêm sempre do catálogo do servidor, nunca do navegador.
  const { itens: cat } = await carregarCatalogo(env, request);
  const porSku = new Map(cat.map(p => [p.s, p]));
  const itens = [];
  for (const i of body.itens) {
    const p = porSku.get(String(i.sku));
    const qtd = Math.floor(Number(i.qtd));
    if (!p || !(qtd > 0)) continue;
    if (qtd > p.e) return json({ erro: `Só temos ${p.e} de "${p.n}" no estoque agora.` }, 409);
    itens.push({ sku: p.s, nome: p.n, qtd, preco: p.p, subtotal: Math.round(qtd * p.p * 100) / 100 });
  }
  if (!itens.length) return json({ erro: 'Os itens da comanda não estão mais disponíveis.' }, 409);
  const total = Math.round(itens.reduce((a, i) => a + i.subtotal, 0) * 100) / 100;

  const agora = new Date();
  const numero = 'S' + agora.getTime().toString(36).slice(-6).toUpperCase();
  const hora = agora.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour12: false });
  const data = agora.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

  // Identifica o cliente pelo telefone nos contatos do Olist (número na frente do nome).
  let cliente = null;
  if (env.DB) {
    try { await schema(env.DB); cliente = await acharCliente(env.DB, fone); if (!cliente) cliente = await acharClienteOlist(env, fone); } catch (e) { console.log('cliente', e); }
  }
  const pedido = { numero, data, hora, nome, fone, entrega, endereco, pagamento, obs, itens, total, cliente };

  if (env.SHEETS_URL && env.SHEETS_KEY) {
    try {
      const r = await fetch(env.SHEETS_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chave: env.SHEETS_KEY, pedido }),
        redirect: 'follow',
      });
      if (!r.ok) console.log('planilha respondeu', r.status);
    } catch (e) {
      console.log('falha ao gravar na planilha', e);
    }
  }

  const mensagem =
    `*Pedido FLY ${numero}*\n` +
    itens.map(i => `${i.qtd}x ${i.nome} (${i.sku}) — ${brl(i.subtotal)}`).join('\n') +
    `\n*Total: ${brl(total)}*\n\nNome: ${nome}\nWhatsApp: ${fone}\nEntrega: ${entrega}${endereco ? ' — ' + endereco : ''}` +
    `\nPagamento: ${pagamento} na ${entrega === 'Motoboy' ? 'entrega' : 'retirada'}${obs ? '\nObs: ' + obs : ''}`;

  return json({ ok: true, numero, total, mensagem, whats: env.WHATSAPP || null, ...(env.OLIST_TEST_TOKEN ? { teste: cliente } : {}) });
}
