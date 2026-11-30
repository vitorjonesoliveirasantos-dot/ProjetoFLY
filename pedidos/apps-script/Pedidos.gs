/**
 * FLY — recebe os pedidos do site e grava na planilha Tabela_Pedidos_2026.
 *
 * Como instalar (uma vez):
 * 1. Abra a planilha → Extensões → Apps Script.
 * 2. NÃO apague seus macros: clique no + ao lado de "Arquivos" → Script,
 *    dê o nome PedidosSite e cole este arquivo inteiro nesse arquivo novo.
 * 3. Troque SITE_CHAVE abaixo por um texto aleatório longo (o mesmo que vai em SHEETS_KEY no Cloudflare).
 * 4. Implantar → Nova implantação → tipo "App da Web"
 *    - Executar como: Eu
 *    - Quem pode acessar: Qualquer pessoa
 *    Copie a URL gerada e cadastre como SHEETS_URL no Cloudflare.
 *
 * O que ele faz em cada pedido:
 * - Aba "Pedidos Site": uma linha com todos os dados e itens (cria a aba se não existir).
 * - Aba "Principal": preenche a primeira linha livre com Cliente, Atendente = SITE, horário,
 *   status em "Imprimir", NP e endereço diferente (se for motoboy). As colunas de fórmula
 *   (frete e bairro) não são tocadas.
 */

const SITE_CHAVE = 'TROQUE-POR-UM-TEXTO-ALEATORIO-LONGO';
const SITE_ESCREVER_PRINCIPAL = true;
const SITE_PLANILHA_ID = '1kd0GDgA-m957LYi2PwigDfPYYsjmXMegxdwdNAdeuYQ';

function doPost(e) {
  let dados;
  try { dados = JSON.parse(e.postData.contents); } catch (err) { return siteResposta({ ok: false, erro: 'json' }); }
  if (!dados || dados.chave !== SITE_CHAVE) return siteResposta({ ok: false, erro: 'chave' });
  const p = dados.pedido;
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    siteGravarPedidosSite(ss, p);
    if (SITE_ESCREVER_PRINCIPAL) siteGravarPrincipal(ss, p);
    return siteResposta({ ok: true });
  } catch (err) {
    console.error('Pedido do site ' + (p && p.numero) + ': ' + (err && err.stack || err));
    return siteResposta({ ok: false, erro: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

function siteGravarPedidosSite(ss, p) {
  let aba = ss.getSheetByName('Pedidos Site');
  if (!aba) {
    aba = ss.insertSheet('Pedidos Site');
    aba.appendRow(['Data', 'Hora', 'Nº pedido', 'Nome', 'WhatsApp', 'Entrega', 'Endereço', 'Pagamento', 'Itens', 'Total', 'Obs', 'Nº cliente', 'Status']);
    aba.setFrozenRows(1);
  }
  const itens = p.itens.map(i => `${i.qtd}x ${i.sku} ${i.nome}`).join('\n');
  const c = p.cliente;
  const nome = c ? c.nome + (siteNorm(c.nome) !== siteNorm(p.nome) ? ' (digitou: ' + p.nome + ')' : '') : p.nome + ' (NOVO)';
  aba.appendRow([p.data, p.hora, p.numero, nome, "'" + p.fone, p.entrega, p.endereco, p.pagamento, itens, p.total, p.obs, c ? c.numero : 'NOVO', 'Novo']);
}

function siteGravarPrincipal(ss, p) {
  const aba = ss.getSheetByName('Principal');
  if (!aba) return;
  const ultima = Math.max(aba.getLastRow(), 2);
  const colA = aba.getRange(2, 1, ultima - 1, 1).getValues();
  const vazia = colA.findIndex(r => String(r[0]).trim() === '');
  const linha = vazia >= 0 ? vazia + 2 : ultima + 1;
  const retirada = p.entrega !== 'Motoboy';
  const c = p.cliente;
  // Cliente cadastrado: usa o número dele (frete e bairro saem das fórmulas). Sem cadastro: NOVO.
  aba.getRange(linha, 1, 1, 3).setValues([[c ? c.numero : 'NOVO', 'SITE', p.hora]]); // Cliente, Atendente, OK Cliente
  const extra = c ? '' : ' NOVO: ' + p.nome + ' ' + p.fone;
  aba.getRange(linha, 6).setValue((retirada ? 'Retirada ' : '') + 'SITE ' + p.numero + (p.obs ? ' – ' + p.obs : '') + extra); // Imprimir
  aba.getRange(linha, 10).setValue('NP');                                                 // Pagamento
  // Endereço diferente só quando o digitado não bate com o do cadastro.
  if (!retirada && (!c || !siteMesmoEndereco(c.endereco, p.endereco))) {
    aba.getRange(linha, 12, 1, 2).setValues([['Sim', p.endereco]]);
  }
}

function siteNorm(t) {
  return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function siteMesmoEndereco(cad, dig) {
  const a = siteNorm(cad), b = siteNorm(dig);
  if (!a || !b) return false;
  const rua = a.replace(/\d+$/, '').slice(0, 12);
  const num = (String(cad).match(/\d+/) || [''])[0];
  return b.includes(rua) && (!num || String(dig).includes(num));
}

function siteResposta(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
