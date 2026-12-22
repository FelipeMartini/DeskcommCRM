---
impacto: capacidade_nova
secao: adicionado
titulo: Um número que atende mais de um negócio pode etiquetar o contato pela frase da primeira mensagem
---

A organização pode declarar, em `settings.etiqueta_por_frase.regras`, frases de entrada e a etiqueta que cada uma põe no contato (`{ frase, etiqueta, exceto_com? }`, até 20 regras; a frase precisa ter 12 caracteres ou mais depois de normalizada, sem acento, pontuação nem diferença de caixa). Quem abre a conversa pelo texto pré-preenchido do link de um site recebe a etiqueta na própria entrada da mensagem, antes de o card nascer e antes de o agente ser acordado: o público do agente (`include_tags`/`exclude_tags`) lê a etiqueta do contato, e quem chega sem etiqueta passa por qualquer exclusão, então a etiqueta posta depois do turno chegaria tarde. `exceto_com` impede que quem já tem uma etiqueta mais forte (por exemplo, o cliente com contrato) seja rebaixado ao colar a frase. A junção acontece dentro do banco, como na ação `add_tag`; o evento `contact.tag_added` e a auditoria `contact.tags_changed` saem como se a etiqueta tivesse sido posta na tela. Não depende do motor de regras de automação nem do worker. Sem a configuração nada muda; sem migration.
