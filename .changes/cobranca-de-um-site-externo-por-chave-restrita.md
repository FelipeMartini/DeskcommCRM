---
impacto: capacidade_nova
secao: adicionado
titulo: Um site de fora pode enviar cobranças por WhatsApp com uma chave que só sabe fazer isso
---

A chave nova (`cobranca_externa:enviar`, marcada sozinha em Configurações › Chaves de API) abre uma única rota, `POST /api/v1/cobranca-externa/enviar`, com `{ phone_number, body }` e `Idempotency-Key`. Ela só envia para contato que já existe e tem a etiqueta de aprovação, só com link dos domínios permitidos, até 20 mensagens por chave em 24 horas, sem prévia de link, e nada fica em fila com o WhatsApp fora do ar. A resposta traz só o id e o status da mensagem, e o contato passa a ser atendido por gente. Sem a configuração da organização (`settings.cobranca_externa`, com `etiqueta` e `dominios`), a rota recusa tudo. Sem migration; quem não criar essa chave não muda nada.
