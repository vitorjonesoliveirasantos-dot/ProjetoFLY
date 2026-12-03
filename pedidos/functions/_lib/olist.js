// Conexão do site com o Olist ERP (API v3, OAuth2) e banco D1 do catálogo.
//
// Bindings e variáveis no Cloudflare Pages:
//   DB                   banco D1 (fly-pedidos)
//   OLIST_CLIENT_ID      secret
//   OLIST_CLIENT_SECRET  secret
//   ADMIN_KEY            secret, senha do painel /admin.html

export const API = 'https://api.tiny.com.br/public-api/v3';
const AUTH = 'https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect';

export function callbackUrl(request) {
  return new URL('/api/olist/callback', request.url).toString();
}

let pronto = false;
export async function schema(db) {
  if (pronto) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS produtos (
      id INTEGER PRIMARY KEY, sku TEXT, nome TEXT, preco REAL, tipo TEXT,
      estoque REAL DEFAULT 0, cat TEXT, marca TEXT, img TEXT, ciclo INTEGER, atualizado INTEGER)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS produtos_sku ON produtos(sku)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS contatos (
      id INTEGER PRIMARY KEY, numero TEXT, nome TEXT, fones TEXT, endereco TEXT, bairro TEXT, ciclo INTEGER)`),
  ]);
  // Colunas novas (bancos já criados): data de atualização no Olist e se o detalhe já foi lido.
  for (const c of ['atu TEXT', 'det INTEGER']) await db.prepare('ALTER TABLE contatos ADD COLUMN ' + c).run().catch(() => {});
  await db.prepare('ALTER TABLE produtos ADD COLUMN local TEXT').run().catch(() => {});
  pronto = true;
}

export async function getCfg(db, k) {
  const r = await db.prepare('SELECT v FROM config WHERE k=?').bind(k).first();
  return r ? r.v : null;
}
export async function setCfg(db, k, v) {
  await db.prepare('INSERT INTO config (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE config.v IS NOT excluded.v').bind(k, String(v)).run();
  // (o WHERE evita gravar de novo o mesmo valor: o plano grátis do D1 limita as gravações por dia)
}

export function adminOk(env, chave) {
  const a = String(env.ADMIN_KEY || ''), b = String(chave || '');
  if (a.length < 8 || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function urlLogin(env, request, state) {
  const u = new URL(AUTH + '/auth');
  u.searchParams.set('client_id', env.OLIST_CLIENT_ID);
  u.searchParams.set('redirect_uri', callbackUrl(request));
  u.searchParams.set('scope', 'openid');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('state', state);
  return u.toString();
}

async function pedirToken(env, params) {
  const r = await fetch(AUTH + '/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.OLIST_CLIENT_ID, client_secret: env.OLIST_CLIENT_SECRET, ...params }),
  });
  if (!r.ok) throw new Error('token ' + r.status);
  return r.json();
}

async function salvarToken(db, t) {
  const agora = Date.now();
  await setCfg(db, 'token', JSON.stringify({
    access: t.access_token,
    refresh: t.refresh_token,
    exp: agora + (Number(t.expires_in) || 14400) * 1000,
    rexp: agora + (Number(t.refresh_expires_in) || 86400) * 1000,
  }));
}

export async function trocarCodigo(env, request, code) {
  const t = await pedirToken(env, { grant_type: 'authorization_code', redirect_uri: callbackUrl(request), code });
  await salvarToken(env.DB, t);
}

// Devolve um access token válido, renovando quando faltar menos de 30 min.
export async function token(env) {
  if (env.OLIST_API && env.OLIST_TEST_TOKEN) return env.OLIST_TEST_TOKEN; // só para testes locais
  const raw = await getCfg(env.DB, 'token');
  if (!raw) return null;
  const t = JSON.parse(raw);
  if (t.exp - Date.now() > 30 * 60 * 1000) return t.access;
  if (!t.refresh || t.rexp < Date.now()) return null;
  const novo = await pedirToken(env, { grant_type: 'refresh_token', refresh_token: t.refresh });
  if (!novo.refresh_token) novo.refresh_token = t.refresh;
  await salvarToken(env.DB, novo);
  return novo.access_token;
}

export async function api(env, tk, caminho) {
  const r = await fetch((env.OLIST_API || API) + caminho, { headers: { authorization: 'Bearer ' + tk, accept: 'application/json' } });
  if (r.status === 429) { const e = new Error('limite'); e.limite = true; throw e; }
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(caminho + ' ' + r.status);
  return r.json();
}

// Mesmas regras de categoria/marca do catálogo exportado.
export function categoria(nome, sku = '') {
  const l = nome.toLowerCase();
  if (/\btampa\b/.test(l)) return 'Tampas';
  if (/\bpel[ií]cula\b/.test(l)) return 'Películas';
  if (/\bbateria\b/.test(l)) return 'Baterias';
  if (/\b(dock|conector|placa de carga|flex de carga|sub ?placa)\b/.test(l)) return 'Carga';
  if (/\b(aro lateral|carca[cç]a|chassi|aro)\b/.test(l) && !/\bfr\b|frontal|tela/.test(l)) return 'Carcaças';
  if (/\b(fr|frontal|tela|display|lcd|oled|incell)\b/.test(l)) return 'Telas';
  if (/\b(flex|gaveta|lente|alto falante|falante|c[aâ]mera|bot[aã]o|fpc|biometria|antena|auricular|microfone|frame)\b/.test(l)) return 'Flex e peças';
  if (/^F\d/.test(sku) || /\b(chave|esp[aá]tula|solda|pin[cç]a|bisturi|mult[ií]metro|estanho|fluxo|ventosa|manta|organizador|ferro|malha|pasta)\b/.test(l)) return 'Ferramentas';
  return 'Acessórios';
}
export function marca(nome, sku = '') {
  const l = nome.toLowerCase();
  if (l.includes('iphone') || /^i\d/.test(sku)) return 'iPhone';
  if (/redmi|xiaomi|poco|\bmi \d|\bmi note/.test(l) || sku[0] === 'X') return 'Xiaomi';
  if (/\bmoto\b|motorola/.test(l) || /^M\d/.test(sku)) return 'Motorola';
  if (/samsung|galaxy|\b[amsj]\d{1,3}\b/.test(l) || /^S\d/.test(sku)) return 'Samsung';
  return 'Outras';
}

// Telefones: só dígitos, sem o 55 do país. Guarda os 8 últimos dígitos de cada número,
// que é o que bate mesmo quando um tem o 9 extra ou o DDD e o outro não.
export function digitos(t) {
  let d = String(t || '').replace(/\D/g, '');
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  return d;
}
export function chaveFone(t) {
  const d = digitos(t);
  return d.length >= 8 ? d.slice(-8) : '';
}
// "4389 Fulano de Tal" → { numero: '4389', nome: 'Fulano de Tal' }
export function separarNumero(nome, codigo) {
  const m = String(nome || '').trim().match(/^(\d{1,6})\s*[-–.]?\s*(.*)$/);
  if (m) return { numero: m[1], nome: m[2] || m[1] };
  return { numero: /^\d{1,6}$/.test(String(codigo || '').trim()) ? String(codigo).trim() : '', nome: String(nome || '').trim() };
}
// Junta os telefones de um contato (lista ou detalhe do Olist) no formato " 8dig dddnum ... ".
export function fonesDe(c) {
  const fones = new Set();
  for (const t of [c.celular, c.telefone, c.telefoneAdicional, ...(c.contatos || []).map(x => x.telefone)]) {
    const k = chaveFone(t);
    if (k) { fones.add(k); fones.add(digitos(t)); }
  }
  return ' ' + [...fones].join(' ') + ' ';
}
export async function acharCliente(db, fone) {
  const k = chaveFone(fone);
  if (!k) return null;
  const { results } = await db.prepare("SELECT numero, nome, endereco, bairro, fones FROM contatos WHERE fones LIKE ? LIMIT 5").bind('% ' + k + ' %').all();
  if (!results.length) return null;
  const ddd = digitos(fone).length >= 10 ? digitos(fone).slice(0, 2) : '';
  const comDdd = results.find(r => !ddd || r.fones.includes(' ' + ddd + k + ' ') || r.fones.includes(' ' + ddd + '9' + k + ' '));
  // Sem DDD que confirme: só aceita se o cadastro guardou o número sem DDD.
  const semDdd = results.filter(r => !r.fones.trim().split(' ').some(f => f.length >= 10 && f.endsWith(k)));
  const r = comDdd || (semDdd.length === 1 ? semDdd[0] : null);
  return r && r.numero ? { numero: r.numero, nome: r.nome, endereco: r.endereco, bairro: r.bairro } : null;
}

// Plano B na hora do pedido: pergunta ao Olist pelo celular (o banco local pode ainda
// não ter o telefone daquele cliente). Só aceita cadastro com número na frente do nome.
export async function acharClienteOlist(env, fone) {
  const tk = await token(env);
  const d = digitos(fone);
  if (!tk || d.length < 10) return null;
  const ddd = d.slice(0, 2), n = d.slice(2);
  const fmt = n.length === 9 ? `(${ddd}) ${n.slice(0, 5)}-${n.slice(5)}` : `(${ddd}) ${n.slice(0, 4)}-${n.slice(4)}`;
  for (const v of [fmt, d]) {
    const r = await api(env, tk, '/contatos?limit=5&celular=' + encodeURIComponent(v)).catch(() => null);
    for (const c of (r && r.itens) || []) {
      if (!fonesDe(c).includes(' ' + chaveFone(d) + ' ')) continue;
      const { numero, nome } = separarNumero(c.nome, c.codigo);
      if (!numero) continue;
      const e = c.endereco || {};
      if (env.DB) await env.DB.prepare('UPDATE contatos SET fones=? WHERE id=?').bind(fonesDe(c), c.id).run().catch(() => {});
      return { numero, nome, endereco: [e.endereco, e.numero].filter(Boolean).join(', '), bairro: e.bairro || '' };
    }
  }
  return null;
}
