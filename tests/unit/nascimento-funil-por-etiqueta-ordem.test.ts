import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * O FUNIL PELA ETIQUETA TEM LUGAR NA ORDEM DO NASCIMENTO.
 *
 * Campanha que declara funil > etiqueta > funil do número > funil padrão, e quem já é
 * cliente não passa por nenhum dos dois do meio. Trocar a ordem não quebra tipo nem
 * derruba nada: o card só nasceria no funil errado, em silêncio — no número que atende
 * dois negócios, o lead de um negócio apareceria na coluna do outro. Só um teste que leia
 * a ordem a segura.
 *
 * Lê o texto de `garantirLeadDaConversa` (do início da função ao fim do arquivo) e confere
 * as posições.
 */
const fonte = readFileSync(resolve(__dirname, "../../lib/leads/nascimento-do-lead.ts"), "utf8");
const inicio = fonte.indexOf("export async function garantirLeadDaConversa(");
const corpo = fonte.slice(inicio);

const pos = (trecho: string): number => corpo.indexOf(trecho);

describe("nascimento do lead · o funil pela etiqueta", () => {
  it("existe uma chamada, e uma só, dentro de garantirLeadDaConversa", () => {
    expect(inicio).toBeGreaterThan(-1);
    expect(corpo.split("await funilPelaEtiqueta(").length - 1).toBe(1);
  });

  it("vem DEPOIS da leitura da campanha e ANTES do número", () => {
    const etiqueta = pos("await funilPelaEtiqueta(");
    expect(pos("await origemDeCampanhaDaConversa(")).toBeGreaterThan(-1);
    expect(etiqueta).toBeGreaterThan(pos("await origemDeCampanhaDaConversa("));
    expect(pos("await numeroDaConversa(")).toBeGreaterThan(etiqueta);
    expect(pos("await funilDoNumero(")).toBeGreaterThan(etiqueta);
  });

  it("não passa na frente da campanha nem do funil de clientes", () => {
    const trecho = corpo.slice(pos("const daEtiqueta ="), pos("const numero ="));
    expect(trecho).toContain("origemDaCampanha?.pipelineId || ehCliente");
    expect(trecho).toContain(": await funilPelaEtiqueta(");
  });

  it("o destino prefere a etiqueta ao número e o número ao padrão", () => {
    const a = pos("daEtiqueta ?? doNumero ?? (await funilDeEntrada(");
    expect(a).toBeGreaterThan(-1);
  });

  it("o número nem é consultado quando a etiqueta já decidiu", () => {
    const trecho = corpo.slice(pos("const numero ="), pos("const doNumero ="));
    expect(trecho).toContain("|| daEtiqueta");
  });
});
