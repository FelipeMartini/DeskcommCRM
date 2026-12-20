import { describe, expect, it } from "vitest";

import { corpoDaCobrancaSchema, lerConfiguracao, linksPermitidos } from "./regras";

const DOMINIOS = ["loja.example.com"];

describe("linksPermitidos", () => {
  it.each([
    "Sua fatura de R$ 1.234,56 vence hoje.",
    "Pague em https://loja.example.com/p/abc?t=xyz.",
    "Pague em https://pagar.loja.example.com/p/abc",
    "Acesse loja.example.com/p/abc",
  ])("aceita %j", (texto) => {
    expect(linksPermitidos(texto, DOMINIOS)).toBe(true);
  });

  it.each([
    "Pague em https://outra.example.net/p/abc",
    "Pague em http://loja.example.com/p/abc",
    "Pague em https://loja.example.com@outra.example.net/p",
    "Pague em https://loja.example.com.outra.example.net/p",
    "Pague em https://naoloja.example.com/p",
    "Acesse outra.example.net/p/abc",
    "Acesse 203.0.113.9/p/abc",
    "Acesse www.outra.net",
    // Sósia com um "о" cirílico no lugar do latino.
    "Acesse l\u043eja.example.com/p",
    "Pague em tg://resolve?domain=alguem",
  ])("recusa %j", (texto) => {
    expect(linksPermitidos(texto, DOMINIOS)).toBe(false);
  });

  it("sem domínio configurado, nenhum link passa e texto sem link passa", () => {
    expect(linksPermitidos("Pague em https://loja.example.com/p", [])).toBe(false);
    expect(linksPermitidos("Sua fatura vence hoje.", [])).toBe(true);
  });
});

describe("lerConfiguracao", () => {
  it("lê a etiqueta e os domínios da organização", () => {
    expect(
      lerConfiguracao({
        cobranca_externa: { etiqueta: "cliente-x", dominios: ["Loja.Example.com"] },
      }),
    ).toEqual({ etiqueta: "cliente-x", dominios: ["loja.example.com"] });
  });

  it.each([
    null,
    {},
    { cobranca_externa: {} },
    { cobranca_externa: { etiqueta: "" } },
    { cobranca_externa: { etiqueta: "x", dominios: ["https://com-esquema.example.com"] } },
  ])("sem configuração válida (%j) devolve null", (settings) => {
    expect(lerConfiguracao(settings)).toBeNull();
  });
});

describe("corpoDaCobrancaSchema", () => {
  it("recusa campo a mais, para o site não achar que escolhe canal ou conversa", () => {
    expect(
      corpoDaCobrancaSchema.safeParse({
        phone_number: "+5511999990000",
        body: "oi",
        conversation_id: "x",
      }).success,
    ).toBe(false);
  });

  it("recusa texto acima do teto", () => {
    expect(
      corpoDaCobrancaSchema.safeParse({ phone_number: "+5511999990000", body: "a".repeat(1001) })
        .success,
    ).toBe(false);
  });
});
