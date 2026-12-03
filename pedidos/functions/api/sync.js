// POST /api/sync — um "passo" da atualização do catálogo a partir do Olist.
// Chamado a cada minuto pelo Worker agendado (pasta cron/). Cada passo faz no
// máximo ~40 consultas ao Olist (limite de subrequisições do plano grátis).
//
// Ciclo: fase "lista" percorre /produtos (ativos, 100 por página) e grava nome,
// SKU e preço; fase "estoque" consulta /estoque/{id} de cada produto. No fim do
// ciclo, produtos que sumiram do Olist são removidos e o catálogo passa a ser
// servido pelo banco (carga_completa = 1).
//
// GET /api/sync?key=ADMIN_KEY — mostra o andamento (usado pelo /admin.html).

import { schema, getCfg, setCfg, token, api, categoria, marca, adminOk, separarNumero, fonesDe } from '../_lib/olist.js';

const ORCAMENTO = 40;
const PARALELO = 5;

function json(o, s = 200) {
  return new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

export async function onRequestGet({ request, env }) {
  if (!adminOk(env, new URL(request.url).searchParams.get('key'))) return json({ erro: 'senha' }, 401);
  await schema(env.DB);
  const [fase, offset, cursor, ciclo, completa, ultimo, erro, tk, total, comEstoque] = await Promise.all([
    getCfg(env.DB, 'fase'), getCfg(env.DB, 'offset'), getCfg(env.DB, 'cursor'), getCfg(env.DB, 'ciclo'),
    getCfg(env.DB, 'carga_completa'), getCfg(env.DB, 'ultimo_passo'), getCfg(env.DB, 'ultimo_erro'), getCfg(env.DB, 'token'),
    env.DB.prepare('SELECT COUNT(*) n FROM produtos').first('n'),
    env.DB.prepare('SELECT COUNT(*) n FROM produtos WHERE estoque > 0').first('n'),
  ]);
  const pos = await env.DB.prepare('SELECT COUNT(*) n FROM produtos WHERE id <= ?').bind(Number(cursor || 0)).first('n');
  return json({
    conectado: Boolean(tk), fase: fase || 'lista', offset: Number(offset || 0), estoqueConferido: fase === 'estoque' ? pos : null,
    ciclo: Number(ciclo || 1), cargaCompleta: completa === '1', produtos: total, comEstoque,
    ultimoPasso: ultimo ? new Date(Number(ultimo)).toISOString() : null, ultimoErro: erro,
  });
}

export async function onRequestPost({ env }) {
  if (!env.DB) return json({ erro: 'sem banco' }, 500);
  await schema(env.DB);
  const agora = Date.now();

  // Trava: no máximo um passo a cada 50 s, mesmo que chamem várias vezes.
  const trava = await env.DB.prepare(
    `INSERT INTO config (k,v) VALUES ('ultimo_passo', ?1) ON CONFLICT(k) DO UPDATE SET v=?1 WHERE CAST(config.v AS INTEGER) < ?2`
  ).bind(String(agora), agora - Number(env.TRAVA_MS ?? 50000)).run();
  if (!trava.meta.changes) return json({ ok: true, pulado: true });

  try {
    const tk = await token(env);
    if (!tk) return json({ ok: false, erro: 'Olist não conectado' });
    const ciclo = Number(await getCfg(env.DB, 'ciclo') || 1);
    const fase = (await getCfg(env.DB, 'fase')) || 'lista';
    // Dia de hoje (São Paulo) como número. Serve de "marca" nas linhas: produtos e contatos só
    // são regravados quando mudam ou uma vez por dia, para caber no limite diário de gravações do D1.
    const hoje = Math.floor((agora - 3 * 3600 * 1000) / 86400000);
    let feitas = 0;

    // Uma vez por dia: copia os contatos do Olist (número do cliente, telefones, endereço).
    if ((await getCfg(env.DB, 'contatos_dia')) !== String(hoje)) {
      let off = Number(await getCfg(env.DB, 'contatos_offset') || 0);
      while (feitas < 8) {
        const d = await api(env, tk, `/contatos?limit=100&offset=${off}`);
        feitas++;
        const itens = (d && d.itens) || [];
        const stmts = itens.map(c => {
          const { numero, nome } = separarNumero(c.nome, c.codigo);
          const e = c.endereco || {};
          const end = [e.endereco, e.numero].filter(Boolean).join(', ');
          // A listagem do Olist costuma vir sem telefone: mantém o que o detalhe já trouxe
          // e só volta a ler o detalhe quando o cadastro foi alterado no Olist.
          return env.DB.prepare(`INSERT INTO contatos (id, numero, nome, fones, endereco, bairro, ciclo, atu) VALUES (?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET numero=excluded.numero, nome=excluded.nome,
            fones=CASE WHEN trim(excluded.fones)<>'' THEN excluded.fones ELSE contatos.fones END,
            endereco=excluded.endereco, bairro=excluded.bairro, ciclo=excluded.ciclo,
            det=CASE WHEN contatos.atu IS excluded.atu THEN contatos.det ELSE NULL END, atu=excluded.atu`)
            .bind(c.id, numero, nome, fonesDe(c), end, e.bairro || '', hoje, c.dataAtualizacao || '');
        });
        if (stmts.length) await env.DB.batch(stmts);
        off += itens.length;
        if (itens.length < 100) {
          await env.DB.prepare('DELETE FROM contatos WHERE ciclo < ?').bind(hoje).run();
          await setCfg(env.DB, 'contatos_offset', '0');
          await setCfg(env.DB, 'contatos_dia', String(hoje));
          return json({ ok: true, fase: 'contatos→ok', contatos: off });
        }
      }
      await setCfg(env.DB, 'contatos_offset', String(off));
      return json({ ok: true, fase: 'contatos', offset: off });
    }

    // Clientes numerados ainda sem telefone lido: busca o detalhe (até 40 por passo).
    // Devagar (20 por passo, 2 de cada vez): o Olist corta com 429 quando passa do limite.
    // Reveza minuto a minuto com o estoque, para o catálogo não ficar parado.
    // Desligado: o Olist limita as consultas e o estoque tem prioridade. O pedido já busca o cliente
    // pelo celular na hora (acharClienteOlist). Para religar, troque false por true.
    const semDet = !false ? { results: [] }
      : await env.DB.prepare("SELECT id FROM contatos WHERE numero<>'' AND det IS NULL ORDER BY id LIMIT 20").all();
    if (semDet.results.length) {
      const ids = semDet.results.map(r => r.id);
      for (let i = 0; i < ids.length; i += 2) {
        const lote = ids.slice(i, i + 2);
        let parou = false;
        const resp = await Promise.all(lote.map(id => api(env, tk, `/contatos/${id}`).catch(e => { if (e.limite) parou = true; return undefined; })));
        const stmts = [];
        lote.forEach((id, j) => {
          const c = resp[j];
          if (c === undefined) return;
          if (!c) { stmts.push(env.DB.prepare('UPDATE contatos SET det=? WHERE id=?').bind(ciclo, id)); return; }
          const e = c.endereco || {};
          const end = [e.endereco, e.numero].filter(Boolean).join(', ');
          stmts.push(env.DB.prepare(`UPDATE contatos SET fones=?, endereco=CASE WHEN ?<>'' THEN ? ELSE endereco END,
            bairro=CASE WHEN ?<>'' THEN ? ELSE bairro END, det=? WHERE id=?`).bind(fonesDe(c), end, end, e.bairro || '', e.bairro || '', ciclo, id));
        });
        if (stmts.length) await env.DB.batch(stmts);
        if (parou) return json({ ok: true, fase: 'contatos-detalhe', pausa: 'limite do Olist' });
      }
      return json({ ok: true, fase: 'contatos-detalhe', lidos: ids.length });
    }

    if (fase === 'lista') {
      let offset = Number(await getCfg(env.DB, 'offset') || 0);
      // Marca da volta = dia em que a volta começou (a volta pode passar da meia-noite).
      if (!offset) await setCfg(env.DB, 'marca_volta', String(hoje));
      const marcaVolta = Number(await getCfg(env.DB, 'marca_volta') || hoje);
      // (marca_volta só existe se a volta começou com este código; senão a limpeza do fim é pulada)
      while (feitas < 8) {
        const d = await api(env, tk, `/produtos?situacao=A&limit=100&offset=${offset}`);
        feitas++;
        const itens = (d && d.itens) || [];
        const stmts = [];
        for (const p of itens) {
          if (p.tipoVariacao === 'P' || p.tipo === 'K') continue; // pai de variação / kit: o estoque está nos filhos
          const nome = String(p.descricao || '').replace(/\s+/g, ' ').trim();
          const sku = String(p.sku || '').trim();
          if (!nome || !sku) continue;
          stmts.push(env.DB.prepare(
            `INSERT INTO produtos (id, sku, nome, preco, tipo, cat, marca, ciclo, atualizado) VALUES (?,?,?,?,?,?,?,?,?)
             ON CONFLICT(id) DO UPDATE SET sku=excluded.sku, nome=excluded.nome, preco=excluded.preco, tipo=excluded.tipo,
             cat=excluded.cat, marca=excluded.marca, ciclo=excluded.ciclo
             WHERE produtos.sku IS NOT excluded.sku OR produtos.nome IS NOT excluded.nome OR produtos.preco IS NOT excluded.preco
             OR produtos.tipo IS NOT excluded.tipo OR produtos.cat IS NOT excluded.cat OR produtos.marca IS NOT excluded.marca
             OR produtos.ciclo IS NOT excluded.ciclo`
          ).bind(p.id, sku, nome, Number(p.precos?.preco) || 0, p.tipo || '', categoria(nome, sku), marca(nome, sku), marcaVolta, agora));
        }
        if (stmts.length) await env.DB.batch(stmts);
        offset += itens.length;
        if (itens.length < 100) {
          await setCfg(env.DB, 'fase', 'estoque');
          await setCfg(env.DB, 'cursor', '0');
          await setCfg(env.DB, 'offset', '0');
          return json({ ok: true, fase: 'lista→estoque', produtos: offset });
        }
      }
      await setCfg(env.DB, 'offset', String(offset));
      return json({ ok: true, fase: 'lista', offset });
    }

    // fase estoque (devagar: o Olist corta com 429; o avanço é salvo a cada lote)
    const cursor = Number(await getCfg(env.DB, 'cursor') || 0);
    const { results } = await env.DB.prepare('SELECT id FROM produtos WHERE id > ? ORDER BY id LIMIT 24').bind(cursor).all();
    let ultimo = cursor, parou = false;
    for (let i = 0; i < results.length && !parou; i += 1) {
      if (i) await new Promise(r => setTimeout(r, 1500)); // uma consulta a cada 1,5 s
      const lote = results.slice(i, i + 1);
      const resp = await Promise.all(lote.map(r => api(env, tk, `/estoque/${r.id}`).catch(e => { if (e.limite) parou = true; return undefined; })));
      if (resp.some(x => x === undefined) && parou) break;
      const stmts = [];
      lote.forEach((r, j) => {
        const e = resp[j];
        if (e === undefined) return;
        const disp = e ? Number(e.disponivel ?? e.saldo ?? 0) : 0;
        const local = e && e.localizacao ? String(e.localizacao).trim() : '';
        // Só grava quando o estoque ou a localização mudou.
        stmts.push(env.DB.prepare('UPDATE produtos SET estoque=?1, local=?2, atualizado=?3 WHERE id=?4 AND (estoque IS NOT ?1 OR local IS NOT ?2)')
          .bind(disp, local, agora, r.id));
      });
      if (stmts.length) await env.DB.batch(stmts);
      ultimo = lote[lote.length - 1].id;
    }
    if (ultimo !== cursor) await setCfg(env.DB, 'cursor', String(ultimo)); // avanço salvo uma vez por passo
    if (parou) return json({ ok: true, fase: 'estoque', cursor: ultimo, pausa: 'limite do Olist' });
    if (results.length < 24) {
      // Some do banco o que não apareceu na lista desde o começo desta volta.
      // (Só quando a volta começou já com a marca, para não apagar o catálogo na primeira volta após a mudança.)
      const marcaVolta = await getCfg(env.DB, 'marca_volta');
      if (marcaVolta) await env.DB.prepare('DELETE FROM produtos WHERE ciclo < ?').bind(Number(marcaVolta)).run();
      await setCfg(env.DB, 'ciclo', String(ciclo + 1));
      await setCfg(env.DB, 'fase', 'lista');
      await setCfg(env.DB, 'carga_completa', '1');
      await setCfg(env.DB, 'ultimo_erro', '');
      return json({ ok: true, fase: 'estoque→fim', ciclo });
    }
    return json({ ok: true, fase: 'estoque', cursor: ultimo });
  } catch (e) {
    await setCfg(env.DB, 'ultimo_erro', new Date().toISOString() + ' ' + String(e.message || e)).catch(() => {});
    return json({ ok: false, erro: String(e.message || e) }, e.limite ? 429 : 500);
  }
}
