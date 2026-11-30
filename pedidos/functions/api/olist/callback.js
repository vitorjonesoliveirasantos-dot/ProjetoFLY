// GET /api/olist/callback — o Olist volta aqui depois que você autoriza.
import { schema, getCfg, setCfg, trocarCodigo } from '../../_lib/olist.js';

const pagina = (titulo, texto) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
   <title>${titulo}</title><body style="font:16px system-ui;max-width:520px;margin:15vh auto;padding:0 20px">
   <h1 style="font-size:26px">${titulo}</h1><p>${texto}</p><p><a href="/admin.html">Voltar ao painel</a></p></body>`,
  { headers: { 'content-type': 'text/html; charset=utf-8' } });

export async function onRequestGet({ request, env }) {
  const u = new URL(request.url);
  const code = u.searchParams.get('code');
  const state = u.searchParams.get('state');
  await schema(env.DB);
  const salvo = JSON.parse((await getCfg(env.DB, 'oauth_state')) || '{}');
  if (!code || !state || state !== salvo.state || Date.now() > salvo.exp) {
    return pagina('Não deu certo', 'O link de autorização expirou ou não confere. Volte ao painel e clique em "Conectar ao Olist" de novo.');
  }
  try {
    await trocarCodigo(env, request, code);
    await setCfg(env.DB, 'oauth_state', '');
    return pagina('Olist conectado ✔', 'O site já começou a puxar produtos, preços e estoque. A primeira carga completa leva cerca de 2 horas; até lá o site continua mostrando o catálogo anterior.');
  } catch (e) {
    return pagina('Não deu certo', 'O Olist recusou a conexão (' + String(e.message).replace(/[<>&]/g, '') + '). Confira o Client ID e o Client Secret no Cloudflare.');
  }
}
