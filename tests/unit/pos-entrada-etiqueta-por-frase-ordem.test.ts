import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * A ETIQUETA PELA FRASE TEM LUGAR NA ORDEM DOS EFEITOS.
 *
 * O agente que atende o turno é escolhido pela etiqueta do contato, e quem chega
 * sem etiqueta passa por qualquer exclusão do público do agente. Etiquetar depois
 * do despacho (ou depois de o card nascer) faria o primeiro turno de um número que
 * atende dois negócios cair no agente errado — sem erro e sem log. Trocar a ordem
 * não quebra tipo nem derruba nada em runtime; só um teste que leia a ordem a segura.
 *
 * Lê o texto de `aplicarEfeitosPosEntrada` (do início da função ao fim dela) e confere
 * as posições das chamadas.
 */
const fonte = readFileSync(resolve(__dirname, "../../lib/channels/pos-entrada.ts"), "utf8");
const inicio = fonte.indexOf("export async function aplicarEfeitosPosEntrada(");
const corpo = fonte.slice(inicio, fonte.indexOf("\n}\n", inicio));

const pos = (chamada: string): number => corpo.indexOf(chamada);

describe("pos-entrada · a etiqueta pela frase", () => {
  it("existe uma chamada, e uma só, dentro de aplicarEfeitosPosEntrada", () => {
    expect(inicio).toBeGreaterThan(-1);
    const chamadas = corpo.split("await aplicarEtiquetaPorFrase(admin,").length - 1;
    expect(chamadas).toBe(1);
  });

  it("vem DEPOIS do opt-out: quem pediu para sair não ganha etiqueta de entrada", () => {
    expect(pos("await aplicarOptOut(admin, entrada)")).toBeGreaterThan(-1);
    expect(pos("await aplicarEtiquetaPorFrase(admin,")).toBeGreaterThan(
      pos("await aplicarOptOut(admin, entrada)"),
    );
  });

  it("vem DEPOIS dos desvios (pessoal e módulo): contato pessoal não é etiquetado", () => {
    expect(pos("await desviadaPorModulo(admin, entrada)")).toBeGreaterThan(-1);
    expect(pos("await aplicarEtiquetaPorFrase(admin,")).toBeGreaterThan(
      pos("await desviadaPorModulo(admin, entrada)"),
    );
  });

  it("vem ANTES do card, da campanha e do despacho do agente", () => {
    const etiqueta = pos("await aplicarEtiquetaPorFrase(admin,");
    for (const depois of [
      "await abrirDemanda(admin, entrada",
      "await avaliarCampanha(admin, entrada)",
      "await pedirDespachoDoAgente(admin, entrada)",
    ]) {
      expect(pos(depois), depois).toBeGreaterThan(-1);
      expect(etiqueta, depois).toBeLessThan(pos(depois));
    }
  });
});
