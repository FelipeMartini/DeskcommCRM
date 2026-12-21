---
impacto: capacidade_nova
secao: adicionado
titulo: A cobrança enviada por um site de fora pode levar um PDF anexo, com o texto como legenda
---

A rota `POST /api/v1/cobranca-externa/enviar` aceita um campo opcional `document: { url, filename }`. Com ele, a mensagem sai como documento (sempre PDF) e o `body` vira a legenda. O CRM não baixa nem guarda o arquivo: confere o endereço e o WhatsApp o baixa. O endereço precisa ser `https`, de um dos domínios da configuração da organização (`settings.cobranca_externa.dominios`, ou subdomínio), sem usuário, senha, porta, IP nem fragmento, e passa pela mesma guarda contra endereços internos do envio de mídia; o nome do arquivo termina em `.pdf`. A chave, a etiqueta de aprovação, o teto de 20 mensagens em 24 horas (cada mensagem conta uma vez, com ou sem PDF) e o «Sempre atendimento humano» continuam valendo. Na `Idempotency-Key`, a repetição do mesmo pedido com a assinatura do endereço renovada devolve o mesmo recibo, e não um conflito. Sem migration; quem não manda `document` não muda nada.
