/**
 * FLY — recebe os pedidos do site e grava na planilha Tabela_Pedidos_2026.
 *
 * Como instalar (uma vez):
 * 1. Abra a planilha → Extensões → Apps Script.
 * 2. Apague o conteúdo e cole este arquivo inteiro.
 * 3. Troque CHAVE abaixo por um texto aleatório longo (o mesmo que vai em SHEETS_KEY no Cloudflare).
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

const CHAVE = 'TROQUE-POR-UM-TEXTO-ALEATORIO-LONGO';
const ESCREVER_PRINCIPAL = true;

function doPost(e) {
  let dados;
  try { dados = JSON.parse(e.postData.contents); } catch (err) { return resposta({ ok: false, erro: 'json' }); }
  if (!dados || dados.chave !== CHAVE) return resposta({ ok: false, erro: 'chave' });
  const p = dados.pedido;
  const lock = LockService.getDocumentLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    gravarPedidosSite(ss, p);
    if (ESCREVER_PRINCIPAL) gravarPrincipal(ss, p);
  } finally {
    lock.releaseLock();
  }
  return resposta({ ok: true });
}

function gravarPedidosSite(ss, p) {
  let aba = ss.getSheetByName('Pedidos Site');
  if (!aba) {
    aba = ss.insertSheet('Pedidos Site');
    aba.appendRow(['Data', 'Hora', 'Nº pedido', 'Nome', 'WhatsApp', 'Entrega', 'Endereço', 'Pagamento', 'Itens', 'Total', 'Obs', 'Nº cliente', 'Status']);
    aba.setFrozenRows(1);
  }
  const itens = p.itens.map(i => `${i.qtd}x ${i.sku} ${i.nome}`).join('\n');
  aba.appendRow([p.data, p.hora, p.numero, p.nome, "'" + p.fone, p.entrega, p.endereco, p.pagamento, itens, p.total, p.obs, '', 'Novo']);
}

function gravarPrincipal(ss, p) {
  const aba = ss.getSheetByName('Principal');
  if (!aba) return;
  const colA = aba.getRange(2, 1, Math.max(aba.getLastRow(), 2), 1).getValues();
  let linha = colA.findIndex(r => String(r[0]).trim() === '') + 2;
  if (linha < 2) linha = aba.getLastRow() + 1;
  const retirada = p.entrega !== 'Motoboy';
  aba.getRange(linha, 1, 1, 3).setValues([['SITE', 'SITE', p.hora]]);           // Cliente, Atendente, OK Cliente
  aba.getRange(linha, 6).setValue((retirada ? 'Retirada ' : '') + 'SITE ' + p.numero); // Imprimir
  aba.getRange(linha, 10).setValue('NP');                                         // Pagamento
  if (!retirada) aba.getRange(linha, 12, 1, 2).setValues([['Sim', p.endereco]]); // Endereço diferente / novo
}

function resposta(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
