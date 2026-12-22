---
impacto: capacidade_nova
secao: adicionado
titulo: Um número que atende mais de um negócio pode mandar o card novo ao funil certo pela etiqueta do contato
---

A organização pode declarar, em `settings.funil_por_etiqueta.regras`, qual funil e qual etapa recebem o card de um contato que tem determinada etiqueta (`{ etiqueta, funil, etapa?, exceto_com? }`, até 20 regras; `funil` e `etapa` são os slugs que a tela mostra, e sem `etapa` vale a primeira etapa aberta). Quando uma conversa nova abre um card, a ordem passa a ser: o funil que a campanha declara, depois o da etiqueta, depois o do número, depois o funil padrão. A primeira regra da lista que casa vence, e `exceto_com` tira da regra quem tem uma etiqueta mais forte. Quem já é cliente segue a regra do funil de clientes, como já acontecia com o funil do número, e negócio aberto não muda de funil: a regra vale só para o card que nasce. Funil arquivado, etapa que sumiu ou regra torta não impedem o card: ele nasce onde nasceria sem a regra, com um aviso no log. Contato sem etiqueta não paga nenhuma consulta a mais. Sem a configuração nada muda; sem migration.
