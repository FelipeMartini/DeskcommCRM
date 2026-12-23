import { describe, expect, it } from "vitest";

import * as cobranca from "@/lib/cobranca-externa/regras";

import {
  ESCOPO_PROPOSTA_EXTERNA,
  MARCA_DA_CHAVE_NA_MENSAGEM,
  MARCA_DO_PEDIDO_NA_MENSAGEM,
  TETO_DIARIO_POR_CHAVE,
  corpoDaPropostaSchema,
  lerConfiguracaoDaProposta,
} from "./regras";

describe("o que separa a proposta da cobrança", () => {
  it("tem escopo, marcas e teto próprios, para uma chave não atender a outra nem gastar o teto dela", () => {
    expect(ESCOPO_PROPOSTA_EXTERNA).toBe("proposta_externa:enviar");
    expect(ESCOPO_PROPOSTA_EXTERNA).not.toBe(cobranca.ESCOPO_COBRANCA_EXTERNA);
    expect(MARCA_DA_CHAVE_NA_MENSAGEM).not.toBe(cobranca.MARCA_DA_CHAVE_NA_MENSAGEM);
    expect(MARCA_DO_PEDIDO_NA_MENSAGEM).not.toBe(cobranca.MARCA_DO_PEDIDO_NA_MENSAGEM);
    expect(TETO_DIARIO_POR_CHAVE).toBe(5);
    expect(TETO_DIARIO_POR_CHAVE).toBeLessThan(cobranca.TETO_DIARIO_POR_CHAVE);
  });
});

describe("lerConfiguracaoDaProposta", () => {
  const CONFIG = { etiqueta: "energy-lead", dominios: ["energyforever.com.br"] };

  it("lê settings.proposta_externa", () => {
    expect(lerConfiguracaoDaProposta({ proposta_externa: CONFIG })).toEqual(CONFIG);
  });

  it("não lê a configuração da cobrança: aprovar para cobrança não aprova para proposta", () => {
    expect(lerConfiguracaoDaProposta({ cobranca_externa: CONFIG })).toBeNull();
  });

  it("a configuração da proposta não vale para a cobrança", () => {
    expect(cobranca.lerConfiguracao({ proposta_externa: CONFIG })).toBeNull();
  });

  it.each([
    ["ausente", {}],
    ["nula", null],
    ["texto", "energy-lead"],
    ["sem etiqueta", { proposta_externa: { dominios: ["energyforever.com.br"] } }],
    ["etiqueta vazia", { proposta_externa: { etiqueta: " ", dominios: [] } }],
    ["domínio torto", { proposta_externa: { etiqueta: "x", dominios: ["não é domínio"] } }],
  ])("configuração %s = null, e null não envia", (_caso, settings) => {
    expect(lerConfiguracaoDaProposta(settings)).toBeNull();
  });
});

describe("corpoDaPropostaSchema", () => {
  const CORPO = {
    phone_number: "+5511999990000",
    body: "Sua proposta: https://energyforever.com.br/p/abc",
  };

  it("aceita texto, e texto com PDF", () => {
    expect(corpoDaPropostaSchema.safeParse(CORPO).success).toBe(true);
    expect(
      corpoDaPropostaSchema.safeParse({
        ...CORPO,
        document: {
          url: "https://energyforever.com.br/api/anexo/abc?sig=x",
          filename: "proposta.pdf",
        },
      }).success,
    ).toBe(true);
  });

  it("recusa campo a mais: a chave não escolhe canal, contato nem etapa", () => {
    expect(corpoDaPropostaSchema.safeParse({ ...CORPO, channel_session_id: "x" }).success).toBe(
      false,
    );
    expect(corpoDaPropostaSchema.safeParse({ ...CORPO, stage: "Proposta enviada" }).success).toBe(
      false,
    );
  });
});
