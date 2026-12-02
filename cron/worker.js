// Worker agendado: a cada minuto pede ao site um passo da atualização do estoque.
// Publicado pelo projeto "projetofly" (Workers) a partir do wrangler.jsonc na raiz.
const SITE = 'https://projetofly.pages.dev';

export default {
  async scheduled(_evento, _env, ctx) {
    ctx.waitUntil(fetch(SITE + '/api/sync', { method: 'POST' }).then(r => r.text()).then(t => console.log(t)));
    // Painel de vendas: copia os pedidos de hoje/ontem (só leitura no Olist).
    ctx.waitUntil(fetch(SITE + '/api/vendas', { method: 'POST' }).then(r => r.text()).then(t => console.log(t)));
  },
  async fetch() {
    return new Response('FLY cron ok');
  },
};
