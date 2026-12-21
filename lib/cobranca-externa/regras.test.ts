import { describe, expect, it } from "vitest";

import {
  corpoDaCobrancaSchema,
  corpoDoRecibo,
  enderecoDoDocumento,
  lerConfiguracao,
  linksPermitidos,
} from "./regras";

const DOMINIOS = ["loja.example.com"];

describe("linksPermitidos", () => {
  it.each([
    "Sua fatura de R$ 1.234,56 vence hoje.",
    "Pague em https://loja.example.com/p/abc?t=xyz.",
    "Pague em https://pagar.loja.example.com/p/abc",
    "Acesse loja.example.com/p/abc",
    // O código de barras sozinho, para copiar e colar: só dígitos, com ou sem pontos, hífens e espaços.
    "03399123451234512345123456123451234567890123456",
    "03399.12345 12345.123456 12345.123456 1 12345678901234",
    "82600000001-4 12345678901-2 23456789012-3 34567890123-4",
    "826000000014123456789012234567890123345678901234",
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

const PDF = {
  url: "https://loja.example.com/api/anexo/abc?exp=1&sig=xyz",
  filename: "conta-2026-12.pdf",
};
const CORPO_COM_PDF = { phone_number: "+5511999990000", body: "Sua conta", document: PDF };

describe("corpoDaCobrancaSchema com PDF", () => {
  it("aceita o PDF e mantém só url e filename", () => {
    const lido = corpoDaCobrancaSchema.safeParse(CORPO_COM_PDF);

    expect(lido.success).toBe(true);
    expect(lido.success && lido.data.document).toEqual(PDF);
  });

  it("sem document, o corpo continua sem a chave (o recibo de quem só manda texto não muda)", () => {
    const lido = corpoDaCobrancaSchema.parse({ phone_number: "+5511999990000", body: "oi" });

    expect(Object.keys(lido)).toEqual(["phone_number", "body"]);
  });

  it.each([
    ["campo a mais no document", { ...PDF, mime: "text/html" }],
    ["nome sem .pdf", { ...PDF, filename: "conta.html" }],
    ["nome só com a extensão", { ...PDF, filename: ".pdf" }],
    ["nome com barra", { ...PDF, filename: "pasta/conta.pdf" }],
    ["nome com barra invertida", { ...PDF, filename: "pasta\\conta.pdf" }],
    ["nome com quebra de linha", { ...PDF, filename: "conta\n.pdf" }],
    ["nome grande demais", { ...PDF, filename: `${"a".repeat(100)}.pdf` }],
    ["endereço que não é URL", { ...PDF, url: "conta.pdf" }],
    ["endereço grande demais", { ...PDF, url: `https://loja.example.com/${"a".repeat(2100)}` }],
  ])("recusa %s", (_caso, document) => {
    expect(corpoDaCobrancaSchema.safeParse({ ...CORPO_COM_PDF, document }).success).toBe(false);
  });

  it.each([
    "energy-forever-2026-12-abc.pdf",
    "Conta da CEEE (dezembro).PDF",
    "ceee-2026-12-4001.pdf",
  ])("aceita o nome %j", (filename) => {
    expect(
      corpoDaCobrancaSchema.safeParse({ ...CORPO_COM_PDF, document: { ...PDF, filename } }).success,
    ).toBe(true);
  });
});

describe("enderecoDoDocumento", () => {
  it.each([
    [
      "https://loja.example.com/api/anexo/abc?exp=1&sig=xyz",
      "https://loja.example.com/api/anexo/abc?exp=1&sig=xyz",
    ],
    ["https://pagar.loja.example.com/a.pdf", "https://pagar.loja.example.com/a.pdf"],
    ["https://LOJA.example.com/a.pdf", "https://loja.example.com/a.pdf"],
    ["https://loja.example.com:443/a.pdf", "https://loja.example.com/a.pdf"],
  ])("aceita %j e devolve o endereço normalizado", (bruto, esperado) => {
    expect(enderecoDoDocumento(bruto, DOMINIOS)).toBe(esperado);
  });

  it.each([
    ["http", "http://loja.example.com/a.pdf"],
    ["outro domínio", "https://outra.example.net/a.pdf"],
    ["sósia com prefixo", "https://naoloja.example.com/a.pdf"],
    ["domínio dentro de outro", "https://loja.example.com.outra.example.net/a.pdf"],
    ["usuário e senha", "https://usuario:senha@loja.example.com/a.pdf"],
    ["usuário que esconde o host", "https://loja.example.com@outra.example.net/a.pdf"],
    ["barra invertida que esconde o host", "https://outra.example.net\\@loja.example.com/a.pdf"],
    ["porta explícita", "https://loja.example.com:8443/a.pdf"],
    ["fragmento", "https://loja.example.com/a.pdf#x"],
    ["IPv4", "https://203.0.113.9/a.pdf"],
    ["IPv4 do próprio servidor", "https://10.1.1.4/a.pdf"],
    ["IPv6", "https://[::1]/a.pdf"],
    ["localhost", "https://localhost/a.pdf"],
    ["arquivo local", "file:///etc/passwd"],
    ["sem endereço", "conta.pdf"],
    // Sósia com um "о" cirílico no lugar do latino: o host vira punycode e sai da lista.
    ["sósia de outro alfabeto", "https://l\u043eja.example.com/a.pdf"],
  ])("recusa %s", (_caso, bruto) => {
    expect(enderecoDoDocumento(bruto, DOMINIOS)).toBeNull();
  });

  it("sem domínio configurado, nenhum endereço passa", () => {
    expect(enderecoDoDocumento(PDF.url, [])).toBeNull();
  });
});

describe("corpoDoRecibo", () => {
  const corpo = corpoDaCobrancaSchema.parse(CORPO_COM_PDF);

  it("tira a assinatura do endereço: a repetição com assinatura nova é o mesmo pedido", () => {
    const outraTentativa = corpoDaCobrancaSchema.parse({
      ...CORPO_COM_PDF,
      document: { ...PDF, url: "https://loja.example.com/api/anexo/abc?exp=2&sig=outra" },
    });

    expect(corpoDoRecibo(corpo)).toEqual(corpoDoRecibo(outraTentativa));
    expect(corpoDoRecibo(corpo).document?.url).toBe("https://loja.example.com/api/anexo/abc");
  });

  it("outro arquivo ou outro nome é outro pedido", () => {
    const outroCaminho = corpoDaCobrancaSchema.parse({
      ...CORPO_COM_PDF,
      document: { ...PDF, url: "https://loja.example.com/api/anexo/def?exp=1&sig=xyz" },
    });
    const outroNome = corpoDaCobrancaSchema.parse({
      ...CORPO_COM_PDF,
      document: { ...PDF, filename: "outra-conta.pdf" },
    });

    expect(corpoDoRecibo(outroCaminho)).not.toEqual(corpoDoRecibo(corpo));
    expect(corpoDoRecibo(outroNome)).not.toEqual(corpoDoRecibo(corpo));
  });

  it("sem document devolve o mesmo corpo", () => {
    const soTexto = corpoDaCobrancaSchema.parse({ phone_number: "+5511999990000", body: "oi" });

    expect(corpoDoRecibo(soTexto)).toBe(soTexto);
  });
});
