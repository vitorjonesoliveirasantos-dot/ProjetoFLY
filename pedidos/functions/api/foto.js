// GET /api/foto?sku=X — devolve a primeira foto do produto cadastrada no Olist.
// Busca pelo servidor FLY (Render), rota /produtos/por-sku/{sku}/imagens, que exige
// a chave FLY_CONNECTOR_KEY. A chave fica só aqui no servidor, nunca no navegador.
// A resposta fica em cache por 7 dias para não sobrecarregar o Render nem o Olist.
//
// Variáveis no Cloudflare:
//   FLY_API_URL        endereço do servidor no Render (ex.: https://fly-olist.onrender.com)
//   FLY_CONNECTOR_KEY  mesma chave cadastrada no Render (secret)

const SEMANA = 7 * 24 * 3600;

function primeiraUrl(dados) {
  const lista = Array.isArray(dados) ? dados : (dados?.imagens || dados?.anexos || dados?.itens || []);
  for (const a of lista) {
    const u = typeof a === 'string' ? a : (a?.url || a?.link || a?.anexo);
    if (u && /^https:\/\//.test(u)) return u;
  }
  return null;
}

export async function onRequestGet({ request, env, waitUntil }) {
  const sku = new URL(request.url).searchParams.get('sku') || '';
  if (!sku || sku.length > 40 || !env.FLY_API_URL || !env.FLY_CONNECTOR_KEY) return new Response(null, { status: 404 });

  const cache = caches.default;
  const chave = new Request(new URL('/api/foto?sku=' + encodeURIComponent(sku), request.url));
  const guardada = await cache.match(chave);
  if (guardada) return guardada;

  let resp = new Response(null, { status: 404, headers: { 'cache-control': `public, max-age=${SEMANA}` } });
  try {
    const r = await fetch(`${env.FLY_API_URL.replace(/\/$/, '')}/produtos/por-sku/${encodeURIComponent(sku)}/imagens`, {
      headers: { authorization: `Bearer ${env.FLY_CONNECTOR_KEY}` },
    });
    if (r.ok) {
      const url = primeiraUrl(await r.json());
      if (url) {
        const img = await fetch(url);
        if (img.ok && (img.headers.get('content-type') || '').startsWith('image/')) {
          resp = new Response(img.body, {
            headers: { 'content-type': img.headers.get('content-type'), 'cache-control': `public, max-age=${SEMANA}` },
          });
        }
      }
    }
  } catch (e) {
    console.log('foto', sku, e);
  }
  waitUntil(cache.put(chave, resp.clone()));
  return resp;
}
