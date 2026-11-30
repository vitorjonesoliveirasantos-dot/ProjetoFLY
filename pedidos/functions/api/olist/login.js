// POST /api/olist/login (form com "key" = ADMIN_KEY) → redireciona para o Olist autorizar.
import { schema, setCfg, adminOk, urlLogin } from '../../_lib/olist.js';

export async function onRequestPost({ request, env }) {
  const form = await request.formData();
  if (!adminOk(env, form.get('key'))) return new Response('Senha incorreta.', { status: 401 });
  if (!env.OLIST_CLIENT_ID || !env.OLIST_CLIENT_SECRET) return new Response('Faltam OLIST_CLIENT_ID / OLIST_CLIENT_SECRET no Cloudflare.', { status: 500 });
  await schema(env.DB);
  const state = crypto.randomUUID();
  await setCfg(env.DB, 'oauth_state', JSON.stringify({ state, exp: Date.now() + 10 * 60 * 1000 }));
  return Response.redirect(urlLogin(env, request, state), 302);
}
