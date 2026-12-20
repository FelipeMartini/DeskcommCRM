import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * PARIDADE ENTRE OS DOIS CAMINHOS DO MARCAR COMO PESSOAL.
 *
 * A rota da tela (`app/api/v1/contacts/[id]/personal`) é a do projeto oficial e tem os efeitos
 * escritos nela. O comando do celular e o contato que nasce pessoal passam por `./pessoal`, que é
 * deste fork. Na sincronização em que o oficial acrescentar um efeito na rota, o módulo ficaria
 * para trás sem ninguém ver, e o contato marcado pelo celular continuaria aparecendo onde o marcado
 * pela tela já sumiu. Este teste cobra que toda tabela e toda função de banco tocadas pelo POST da
 * rota também sejam tocadas pelo módulo.
 */
const RAIZ = resolve(__dirname, "../..");
const ler = (caminho: string) => readFileSync(resolve(RAIZ, caminho), "utf8").replace(/\r\n/g, "\n");

function alvos(fonte: string): string[] {
  const achados = [...fonte.matchAll(/\.(from|rpc)\(\s*"([a-z_0-9]+)"/g)].map(
    (m) => `${m[1]}:${m[2]}`,
  );
  return [...new Set(achados)].sort();
}

/**
 * O que é GRAVADO e sobre QUAIS linhas, além de em qual tabela: os objetos de `.update`/`.insert` e
 * os filtros de valor fixo. A única diferença permitida é o dono da marca (`personal_owner_user_id`,
 * #4434), que só existe quando quem marca é uma pessoa na tela; o celular não tem pessoa a gravar.
 */
function gravacoes(fonte: string): string[] {
  const semEspaco = fonte.replace(/^\s*\/\/.*$/gm, "").replace(/\s+/g, "");
  const achados = [
    ...semEspaco.matchAll(/\.(?:update|insert)\(\{.*?\}\)/g),
    ...semEspaco.matchAll(/\.in\("[a-z_]+",\[[^\]]*\]\)/g),
    ...semEspaco.matchAll(/\.eq\("[a-z_]+",(?:"[a-z_]+"|true|false)\)/g),
  ].map((m) =>
    m[0]
      .replace(",personal_owner_user_id:donoNovo", "")
      .replace(/,\}/g, "}")
      .replace(/,\]/g, "]"),
  );
  return [...new Set(achados)].sort();
}

const rota = ler("app/api/v1/contacts/[id]/personal/route.ts");
const inicio = rota.indexOf("export async function POST");
const fim = rota.indexOf("export async function DELETE");
const modulo = ler("lib/contacts/pessoal.ts");

describe("marcar como pessoal: a tela e o celular têm os mesmos efeitos", () => {
  it("a sonda acha o POST da rota e os efeitos que ele tem hoje", () => {
    expect(inicio).toBeGreaterThan(-1);
    expect(fim).toBeGreaterThan(inicio);
    expect(alvos(rota.slice(inicio, fim))).toEqual(
      expect.arrayContaining(["from:contacts", "from:followup_enrollments", "from:cron_jobs"]),
    );
  });

  it("o módulo do fork toca tudo o que o POST da rota toca", () => {
    const doModulo = new Set(alvos(modulo));
    const faltando = alvos(rota.slice(inicio, fim)).filter((alvo) => !doModulo.has(alvo));
    expect(faltando).toEqual([]);
  });
  it("o módulo do fork grava e filtra o mesmo que o POST da rota", () => {
    const daRota = gravacoes(rota.slice(inicio, fim));
    // Sem isto a comparação passaria por vacuidade se a sonda deixasse de achar as gravações.
    expect(daRota.length).toBeGreaterThanOrEqual(8);
    const doModulo = new Set(gravacoes(modulo));
    expect(daRota.filter((trecho) => !doModulo.has(trecho))).toEqual([]);
  });
});
