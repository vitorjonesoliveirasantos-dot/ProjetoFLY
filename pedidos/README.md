# FLY — site de pedidos

Catálogo com o estoque do balcão da FLY. O cliente monta a comanda, informa nome, WhatsApp,
entrega (retirada ou motoboy) e pagamento na entrega. O pedido:

1. é conferido no servidor (preço e estoque vêm do catálogo, não do navegador);
2. entra na planilha de pedidos (aba **Pedidos Site** + linha na **Principal**);
3. abre o WhatsApp da loja com a mensagem pronta.

## Estrutura

```
pedidos/
  public/index.html        site
  public/catalogo.json     estoque e preço balcão (exportado do Olist)
  functions/api/pedido.js  recebe o pedido, grava na planilha
  functions/api/foto.js    foto do produto via servidor FLY (Render)
  functions/api/config.js  liga/desliga fotos, número do WhatsApp
  apps-script/Pedidos.gs   script da planilha (colar no Apps Script)
```

## Cloudflare Pages

- Projeto ligado a este repositório, branch `site-pedidos` (ou `main` depois do merge).
- **Root directory:** `pedidos`
- **Build command:** deixar vazio
- **Build output directory:** `public`

### Variáveis (Settings → Variables and Secrets)

| Nome | Tipo | Valor |
|---|---|---|
| `WHATSAPP` | texto | `5515996949007` |
| `SHEETS_URL` | secret | URL do Web App do Apps Script |
| `SHEETS_KEY` | secret | mesmo texto de `CHAVE` no Pedidos.gs |
| `FLY_API_URL` | texto | endereço do servidor no Render |
| `FLY_CONNECTOR_KEY` | secret | mesma chave do Render (só depois de trocar as credenciais) |

Sem `FLY_API_URL`/`FLY_CONNECTOR_KEY` o site funciona normalmente, só sem fotos.

## Próximas etapas

- Atualizar `catalogo.json` automaticamente (hoje é uma foto do estoque).
- Identificar o cliente pelo telefone nos contatos do Olist (número na frente do nome).
- Criar o pedido de venda no Olist.
