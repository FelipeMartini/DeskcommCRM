import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PISO_DA_FRASE,
  TETO_DE_ETIQUETAS_POR_MENSAGEM,
  TETO_DE_REGRAS,
  TETO_DO_TEXTO_LIDO,
  TTL_DO_MEMO_MS,
  aplicarEtiquetaPorFrase,
  esvaziarMemoDasRegras,
  etiquetasPelaFrase,
  lerRegrasDeEtiqueta,
  normalizarParaFrase,
} from "./etiqueta-por-frase";

const audit = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => audit(...a) }));
const aviso = vi.fn();
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: (...a: unknown[]) => aviso(...a), error: vi.fn() },
}));

const ORG = "org-1";
const CONTATO = "contato-1";
const FRASE_DO_LINK =
  "Olá! Vim pelo site da Energy Forever e quero saber mais sobre energia solar.";

const REGRA_DO_LEAD = {
  frase: "Vim pelo site da Energy Forever",
  etiqueta: "energy-lead",
  exceto_com: ["energy-forever"],
};
const SETTINGS = { etiqueta_por_frase: { regras: [REGRA_DO_LEAD] } };

interface Opcoes {
  settings?: unknown;
  erroDaOrganizacao?: string;
  tagsDoContato?: unknown;
  contatoAusente?: boolean;
  erroDoContato?: string;
  erroDaRpc?: string;
  adicionadas?: string[];
  erroDoEvento?: string;
}

function montarAdmin(o: Opcoes = {}) {
  const lidas = { organizations: 0, contacts: 0 };
  const rpcs: Array<{ nome: string; args: Record<string, unknown> }> = [];
  const admin = {
    from(tabela: "organizations" | "contacts") {
      const cadeia = {
        select: () => cadeia,
        eq: () => cadeia,
        async maybeSingle() {
          lidas[tabela] += 1;
          if (tabela === "organizations") {
            if (o.erroDaOrganizacao) return { data: null, error: { message: o.erroDaOrganizacao } };
            return { data: { settings: o.settings ?? null }, error: null };
          }
          if (o.erroDoContato) return { data: null, error: { message: o.erroDoContato } };
          if (o.contatoAusente) return { data: null, error: null };
          return { data: { tags: o.tagsDoContato ?? [] }, error: null };
        },
      };
      return cadeia;
    },
    async rpc(nome: string, args: Record<string, unknown>) {
      rpcs.push({ nome, args });
      if (nome === "fn_contato_adicionar_etiquetas") {
        if (o.erroDaRpc) return { data: null, error: { message: o.erroDaRpc } };
        const adicionadas = o.adicionadas ?? (args.p_etiquetas as string[]);
        return { data: { tags: adicionadas, adicionadas }, error: null };
      }
      if (nome === "emit_event") {
        return { data: null, error: o.erroDoEvento ? { message: o.erroDoEvento } : null };
      }
      return { data: null, error: null };
    },
  };
  return { admin: admin as never, lidas, rpcs };
}

const entrada = (texto: string | null = FRASE_DO_LINK) => ({
  organizationId: ORG,
  contactId: CONTATO,
  texto,
  requestId: "req-1",
  origem: "waha_webhook",
});

beforeEach(() => {
  esvaziarMemoDasRegras();
  audit.mockClear();
  aviso.mockClear();
  vi.useRealTimers();
});

describe("normalizarParaFrase", () => {
  it("tira acento, pontuação e caixa, e deixa um espaço só", () => {
    expect(normalizarParaFrase("  Olá!  Vim, pelo   SITE… da Energy-Forever ")).toBe(
      "ola vim pelo site da energy forever",
    );
  });
  it("texto só de pontuação vira vazio", () => {
    expect(normalizarParaFrase("!!! ...")).toBe("");
  });
});

describe("lerRegrasDeEtiqueta", () => {
  it("lê a regra boa, normaliza a frase e baixa a caixa da etiqueta", () => {
    const [regra] = lerRegrasDeEtiqueta({
      etiqueta_por_frase: {
        regras: [{ frase: "Vim pelo SITE da Energy Forever", etiqueta: "Energy-Lead" }],
      },
    });
    expect(regra).toEqual({
      fraseNormalizada: "vim pelo site da energy forever",
      etiqueta: "energy-lead",
      exceto_com: [],
    });
  });

  it.each([
    null,
    undefined,
    5,
    "x",
    [],
    {},
    { etiqueta_por_frase: null },
    { etiqueta_por_frase: {} },
    { etiqueta_por_frase: { regras: "x" } },
  ])("forma fora do esperado vira lista vazia (%j)", (settings) => {
    expect(lerRegrasDeEtiqueta(settings)).toEqual([]);
  });

  it("ignora só a regra torta e mantém as boas", () => {
    const regras = lerRegrasDeEtiqueta({
      etiqueta_por_frase: {
        regras: [
          { frase: "oi", etiqueta: "x1" }, // frase abaixo do piso
          { frase: "vim pelo site da empresa", etiqueta: "Com Espaço" }, // etiqueta inválida
          { frase: "vim pelo site da empresa", etiqueta: "boa-etiqueta", extra: 1 }, // campo desconhecido
          { frase: "vim pelo site da empresa", etiqueta: "boa-etiqueta" },
          "texto solto",
          null,
        ],
      },
    });
    expect(regras.map((r) => r.etiqueta)).toEqual(["boa-etiqueta"]);
  });

  it(`a frase só vale com ${PISO_DA_FRASE} caracteres ou mais depois de normalizada`, () => {
    const curta = "a".repeat(PISO_DA_FRASE - 1);
    const justa = "a".repeat(PISO_DA_FRASE);
    const regras = lerRegrasDeEtiqueta({
      etiqueta_por_frase: {
        regras: [
          { frase: curta, etiqueta: "curta" },
          { frase: justa, etiqueta: "justa" },
        ],
      },
    });
    expect(regras.map((r) => r.etiqueta)).toEqual(["justa"]);
  });

  it(`guarda no máximo ${TETO_DE_REGRAS} regras`, () => {
    const regras = Array.from({ length: TETO_DE_REGRAS + 5 }, (_, i) => ({
      frase: `frase de entrada numero ${i}`,
      etiqueta: `etiqueta-${i}`,
    }));
    expect(lerRegrasDeEtiqueta({ etiqueta_por_frase: { regras } })).toHaveLength(TETO_DE_REGRAS);
  });
});

describe("etiquetasPelaFrase", () => {
  const regras = lerRegrasDeEtiqueta(SETTINGS);

  it("casa a frase do link mesmo com acento, pontuação e texto em volta", () => {
    expect(etiquetasPelaFrase(FRASE_DO_LINK, regras, [])).toEqual(["energy-lead"]);
    expect(
      etiquetasPelaFrase("vim pelo SITE da energy-forever!!! quero orçamento", regras, []),
    ).toEqual(["energy-lead"]);
  });

  it("não etiqueta quem não escreveu a frase", () => {
    expect(etiquetasPelaFrase("Boa tarde, preciso de suporte no app", regras, [])).toEqual([]);
    expect(etiquetasPelaFrase("energy forever", regras, [])).toEqual([]);
  });

  it("texto vazio ou nulo não etiqueta", () => {
    expect(etiquetasPelaFrase(null, regras, [])).toEqual([]);
    expect(etiquetasPelaFrase("   ", regras, [])).toEqual([]);
  });

  it("quem já é cliente de contrato não é rebaixado ao colar a frase (exceto_com)", () => {
    expect(etiquetasPelaFrase(FRASE_DO_LINK, regras, ["Energy-Forever"])).toEqual([]);
  });

  it("não repete etiqueta que o contato já tem nem entre regras", () => {
    expect(etiquetasPelaFrase(FRASE_DO_LINK, regras, ["energy-lead"])).toEqual([]);
    const duas = lerRegrasDeEtiqueta({
      etiqueta_por_frase: {
        regras: [
          { frase: "vim pelo site da energy forever", etiqueta: "energy-lead" },
          { frase: "quero saber mais sobre energia", etiqueta: "energy-lead" },
          { frase: "quero saber mais sobre energia", etiqueta: "interesse-solar" },
        ],
      },
    });
    expect(etiquetasPelaFrase(FRASE_DO_LINK, duas, [])).toEqual(["energy-lead", "interesse-solar"]);
  });

  it(`só lê o começo do texto (${TETO_DO_TEXTO_LIDO} caracteres)`, () => {
    const enterrada = `${"x ".repeat(TETO_DO_TEXTO_LIDO)}vim pelo site da energy forever`;
    expect(etiquetasPelaFrase(enterrada, regras, [])).toEqual([]);
  });

  it(`para em ${TETO_DE_ETIQUETAS_POR_MENSAGEM} etiquetas por mensagem`, () => {
    const muitas = lerRegrasDeEtiqueta({
      etiqueta_por_frase: {
        regras: Array.from({ length: TETO_DE_REGRAS }, (_, i) => ({
          frase: "vim pelo site da energy forever",
          etiqueta: `marca-${i}`,
        })),
      },
    });
    expect(etiquetasPelaFrase(FRASE_DO_LINK, muitas, [])).toHaveLength(
      TETO_DE_ETIQUETAS_POR_MENSAGEM,
    );
  });
});

describe("aplicarEtiquetaPorFrase", () => {
  it("caso feliz: lê o contato, junta a etiqueta no banco, anuncia o evento e audita", async () => {
    const { admin, lidas, rpcs } = montarAdmin({ settings: SETTINGS });
    const postas = await aplicarEtiquetaPorFrase(admin, entrada());

    expect(postas).toEqual(["energy-lead"]);
    expect(lidas).toEqual({ organizations: 1, contacts: 1 });
    expect(rpcs.map((r) => r.nome)).toEqual(["fn_contato_adicionar_etiquetas", "emit_event"]);
    expect(rpcs[0]!.args).toEqual({ p_org: ORG, p_contato: CONTATO, p_etiquetas: ["energy-lead"] });
    expect(rpcs[1]!.args).toMatchObject({
      p_event_type: "contact.tag_added",
      p_entity_kind: "contact",
      p_entity_id: CONTATO,
      p_organization_id: ORG,
      p_payload: { added_tags: ["energy-lead"] },
      p_metadata: { source: "etiqueta_por_frase", request_id: "req-1" },
    });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0]![0]).toMatchObject({
      action: "contact.tags_changed",
      organizationId: ORG,
      resourceType: "contact",
      resourceId: CONTATO,
      metadata: {
        added_tags: ["energy-lead"],
        actor_type: "system",
        actor_id: "etiqueta-por-frase",
      },
    });
  });

  it("organização sem a configuração: nada é lido do contato e nada é gravado", async () => {
    const { admin, lidas, rpcs } = montarAdmin({ settings: {} });
    expect(await aplicarEtiquetaPorFrase(admin, entrada())).toEqual([]);
    expect(lidas.contacts).toBe(0);
    expect(rpcs).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("mensagem sem a frase: o contato nem é lido", async () => {
    const { admin, lidas, rpcs } = montarAdmin({ settings: SETTINGS });
    expect(await aplicarEtiquetaPorFrase(admin, entrada("Preciso de ajuda com o app"))).toEqual([]);
    expect(lidas.contacts).toBe(0);
    expect(rpcs).toEqual([]);
  });

  it("texto nulo (mídia sem legenda): nem a configuração é lida", async () => {
    const { admin, lidas } = montarAdmin({ settings: SETTINGS });
    expect(await aplicarEtiquetaPorFrase(admin, entrada(null))).toEqual([]);
    expect(lidas).toEqual({ organizations: 0, contacts: 0 });
  });

  it("contato com a etiqueta mais forte não é rebaixado e nada é gravado", async () => {
    const { admin, rpcs } = montarAdmin({ settings: SETTINGS, tagsDoContato: ["energy-forever"] });
    expect(await aplicarEtiquetaPorFrase(admin, entrada())).toEqual([]);
    expect(rpcs).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("contato inexistente: não grava", async () => {
    const { admin, rpcs } = montarAdmin({ settings: SETTINGS, contatoAusente: true });
    expect(await aplicarEtiquetaPorFrase(admin, entrada())).toEqual([]);
    expect(rpcs).toEqual([]);
  });

  it("o banco diz que nada foi acrescentado: sem evento e sem auditoria", async () => {
    const { admin, rpcs } = montarAdmin({ settings: SETTINGS, adicionadas: [] });
    expect(await aplicarEtiquetaPorFrase(admin, entrada())).toEqual([]);
    expect(rpcs.map((r) => r.nome)).toEqual(["fn_contato_adicionar_etiquetas"]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("falha ao gravar: não lança, avisa no log e não audita", async () => {
    const { admin } = montarAdmin({ settings: SETTINGS, erroDaRpc: "boom" });
    await expect(aplicarEtiquetaPorFrase(admin, entrada())).resolves.toEqual([]);
    expect(aviso).toHaveBeenCalledTimes(1);
    expect(audit).not.toHaveBeenCalled();
  });

  it("falha só no evento: a etiqueta continua gravada e auditada, e o log avisa", async () => {
    const { admin } = montarAdmin({ settings: SETTINGS, erroDoEvento: "sem fila" });
    await expect(aplicarEtiquetaPorFrase(admin, entrada())).resolves.toEqual(["energy-lead"]);
    expect(aviso).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("falha ao ler o contato: não lança", async () => {
    const { admin, rpcs } = montarAdmin({ settings: SETTINGS, erroDoContato: "timeout" });
    await expect(aplicarEtiquetaPorFrase(admin, entrada())).resolves.toEqual([]);
    expect(rpcs).toEqual([]);
    expect(aviso).toHaveBeenCalledTimes(1);
  });

  it("falha ao ler a configuração: não lança e NÃO guarda a falha no memo", async () => {
    const quebrado = montarAdmin({ erroDaOrganizacao: "fora do ar" });
    await expect(aplicarEtiquetaPorFrase(quebrado.admin, entrada())).resolves.toEqual([]);
    expect(aviso).toHaveBeenCalledTimes(1);

    const bom = montarAdmin({ settings: SETTINGS });
    await expect(aplicarEtiquetaPorFrase(bom.admin, entrada())).resolves.toEqual(["energy-lead"]);
    expect(bom.lidas.organizations).toBe(1);
  });

  it("a configuração é memoizada por 30 s por organização e relida depois", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T18:00:00Z"));
    const { admin, lidas } = montarAdmin({ settings: SETTINGS });

    await aplicarEtiquetaPorFrase(admin, entrada());
    await aplicarEtiquetaPorFrase(admin, entrada());
    expect(lidas.organizations).toBe(1);

    vi.setSystemTime(new Date(Date.now() + TTL_DO_MEMO_MS + 1));
    await aplicarEtiquetaPorFrase(admin, entrada());
    expect(lidas.organizations).toBe(2);
  });
});
