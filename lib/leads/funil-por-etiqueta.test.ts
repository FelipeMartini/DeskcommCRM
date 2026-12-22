import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  TETO_DE_REGRAS_DE_FUNIL,
  funilPelaEtiqueta,
  lerRegrasDeFunilPorEtiqueta,
  regraDasEtiquetas,
} from "./funil-por-etiqueta";

const aviso = vi.fn();
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: (...a: unknown[]) => aviso(...a), error: vi.fn() },
}));

const ORG = "org-1";

const REGRA_DO_CLIENTE = { etiqueta: "cliente-x", funil: "clientes-x", etapa: "ativo" };
const REGRA_DO_LEAD = {
  etiqueta: "lead-x",
  funil: "vendas-x",
  etapa: "novo",
  exceto_com: ["cliente-x"],
};
const SETTINGS = { funil_por_etiqueta: { regras: [REGRA_DO_CLIENTE, REGRA_DO_LEAD] } };

interface Opcoes {
  settings?: unknown;
  erroDaOrganizacao?: string;
  funil?: { id: string } | null;
  etapa?: { id: string } | null;
  lancar?: boolean;
}

/** Um banco de mentira que guarda os filtros de cada consulta, para provar o que foi pedido. */
function montarDb(o: Opcoes = {}) {
  const consultas: Array<{
    tabela: string;
    filtros: Record<string, unknown>;
    ordenou: boolean;
    limite: number | null;
  }> = [];
  const db = {
    from(tabela: "organizations" | "crm_pipelines" | "crm_stages") {
      if (o.lancar) throw new Error("banco fora do ar");
      const consulta = {
        tabela: tabela as string,
        filtros: {} as Record<string, unknown>,
        ordenou: false,
        limite: null as number | null,
      };
      consultas.push(consulta);
      const cadeia = {
        select: () => cadeia,
        eq: (coluna: string, valor: unknown) => {
          consulta.filtros[coluna] = valor;
          return cadeia;
        },
        order: () => {
          consulta.ordenou = true;
          return cadeia;
        },
        limit: (n: number) => {
          consulta.limite = n;
          return cadeia;
        },
        async maybeSingle() {
          if (tabela === "organizations") {
            if (o.erroDaOrganizacao) return { data: null, error: { message: o.erroDaOrganizacao } };
            return { data: { settings: o.settings ?? null }, error: null };
          }
          if (tabela === "crm_pipelines") {
            return { data: o.funil === undefined ? { id: "funil-1" } : o.funil, error: null };
          }
          return { data: o.etapa === undefined ? { id: "etapa-1" } : o.etapa, error: null };
        },
      };
      return cadeia;
    },
  };
  return { db: db as never, consultas };
}

beforeEach(() => {
  aviso.mockClear();
});

describe("lerRegrasDeFunilPorEtiqueta", () => {
  it("lê as regras válidas, em ordem, com etapa nula quando ausente", () => {
    const regras = lerRegrasDeFunilPorEtiqueta({
      funil_por_etiqueta: { regras: [{ etiqueta: "lead-x", funil: "vendas-x" }, REGRA_DO_CLIENTE] },
    });
    expect(regras).toEqual([
      { etiqueta: "lead-x", funil: "vendas-x", etapa: null, exceto_com: [] },
      { etiqueta: "cliente-x", funil: "clientes-x", etapa: "ativo", exceto_com: [] },
    ]);
  });

  it("normaliza a caixa e os espaços de etiqueta e slugs", () => {
    const [regra] = lerRegrasDeFunilPorEtiqueta({
      funil_por_etiqueta: {
        regras: [
          { etiqueta: "  Lead-X ", funil: " Vendas-X ", etapa: "NOVO", exceto_com: ["Cliente-X"] },
        ],
      },
    });
    expect(regra).toEqual({
      etiqueta: "lead-x",
      funil: "vendas-x",
      etapa: "novo",
      exceto_com: ["cliente-x"],
    });
  });

  it("ignora a regra torta e mantém a boa (campo a mais, slug inválido, etiqueta com espaço)", () => {
    const regras = lerRegrasDeFunilPorEtiqueta({
      funil_por_etiqueta: {
        regras: [
          { etiqueta: "lead-x", funil: "vendas-x", extra: true },
          { etiqueta: "lead x", funil: "vendas-x" },
          { etiqueta: "lead-x", funil: "Vendas X" },
          { etiqueta: "lead-x", funil: "v" },
          "texto solto",
          null,
          REGRA_DO_CLIENTE,
        ],
      },
    });
    expect(regras).toHaveLength(1);
    expect(regras[0]?.etiqueta).toBe("cliente-x");
  });

  it("sem a chave, ou com a forma errada, é lista vazia", () => {
    for (const settings of [
      null,
      undefined,
      3,
      "x",
      {},
      { funil_por_etiqueta: null },
      { funil_por_etiqueta: {} },
      { funil_por_etiqueta: { regras: "x" } },
    ]) {
      expect(lerRegrasDeFunilPorEtiqueta(settings)).toEqual([]);
    }
  });

  it("respeita o teto de regras", () => {
    const regras = Array.from({ length: TETO_DE_REGRAS_DE_FUNIL + 5 }, (_, i) => ({
      etiqueta: `etiqueta-${i}`,
      funil: "vendas-x",
    }));
    expect(lerRegrasDeFunilPorEtiqueta({ funil_por_etiqueta: { regras } })).toHaveLength(
      TETO_DE_REGRAS_DE_FUNIL,
    );
  });
});

describe("regraDasEtiquetas", () => {
  const regras = lerRegrasDeFunilPorEtiqueta(SETTINGS);

  it("a primeira regra da lista que casa vence", () => {
    expect(regraDasEtiquetas(regras, ["lead-x", "cliente-x"])?.funil).toBe("clientes-x");
  });

  it("exceto_com tira o contato da regra e a seguinte pode valer", () => {
    expect(regraDasEtiquetas(regras, ["lead-x"])?.funil).toBe("vendas-x");
    const soLead = lerRegrasDeFunilPorEtiqueta({ funil_por_etiqueta: { regras: [REGRA_DO_LEAD] } });
    expect(regraDasEtiquetas(soLead, ["lead-x", "cliente-x"])).toBeNull();
  });

  it("compara a etiqueta do contato sem caixa e sem espaço nas pontas", () => {
    expect(regraDasEtiquetas(regras, ["  LEAD-X "])?.funil).toBe("vendas-x");
  });

  it("sem etiqueta que case, ou sem regra, é nulo", () => {
    expect(regraDasEtiquetas(regras, ["outra"])).toBeNull();
    expect(regraDasEtiquetas(regras, [])).toBeNull();
    expect(regraDasEtiquetas([], ["lead-x"])).toBeNull();
  });
});

describe("funilPelaEtiqueta", () => {
  it("contato sem etiqueta não paga nenhuma consulta", async () => {
    const { db, consultas } = montarDb({ settings: SETTINGS });
    expect(await funilPelaEtiqueta(db, ORG, [])).toBeNull();
    expect(consultas).toHaveLength(0);
  });

  it("com etiqueta sem regra, lê só a organização", async () => {
    const { db, consultas } = montarDb({ settings: SETTINGS });
    expect(await funilPelaEtiqueta(db, ORG, ["outra"])).toBeNull();
    expect(consultas.map((c) => c.tabela)).toEqual(["organizations"]);
  });

  it("casa a regra: devolve o funil e a etapa, filtrando pela organização e por slug", async () => {
    const { db, consultas } = montarDb({
      settings: SETTINGS,
      funil: { id: "F" },
      etapa: { id: "E" },
    });
    expect(await funilPelaEtiqueta(db, ORG, ["lead-x"])).toEqual({ pipelineId: "F", stageId: "E" });
    const [, funil, etapa] = consultas;
    expect(funil?.tabela).toBe("crm_pipelines");
    expect(funil?.filtros).toMatchObject({
      organization_id: ORG,
      slug: "vendas-x",
      is_archived: false,
    });
    expect(etapa?.tabela).toBe("crm_stages");
    expect(etapa?.filtros).toMatchObject({
      organization_id: ORG,
      pipeline_id: "F",
      slug: "novo",
      is_archived: false,
      is_won: false,
      is_lost: false,
    });
  });

  it("sem etapa na regra, vale a primeira etapa aberta do funil, por posição", async () => {
    const settings = {
      funil_por_etiqueta: { regras: [{ etiqueta: "lead-x", funil: "vendas-x" }] },
    };
    const { db, consultas } = montarDb({ settings, funil: { id: "F" }, etapa: { id: "E1" } });
    expect(await funilPelaEtiqueta(db, ORG, ["lead-x"])).toEqual({
      pipelineId: "F",
      stageId: "E1",
    });
    const etapa = consultas[2];
    expect(etapa?.filtros).not.toHaveProperty("slug");
    expect(etapa?.filtros).toMatchObject({ is_won: false, is_lost: false, is_archived: false });
    expect(etapa?.ordenou).toBe(true);
    expect(etapa?.limite).toBe(1);
  });

  it("funil que não existe ou foi arquivado: nulo e um aviso (o card nasce no funil de sempre)", async () => {
    const { db } = montarDb({ settings: SETTINGS, funil: null });
    expect(await funilPelaEtiqueta(db, ORG, ["lead-x"])).toBeNull();
    expect(aviso).toHaveBeenCalledTimes(1);
  });

  it("etapa que não existe ou não serve: nulo e um aviso", async () => {
    const { db } = montarDb({ settings: SETTINGS, etapa: null });
    expect(await funilPelaEtiqueta(db, ORG, ["lead-x"])).toBeNull();
    expect(aviso).toHaveBeenCalledTimes(1);
  });

  it("falha ao ler a organização não impede o card: nulo e um aviso", async () => {
    const { db } = montarDb({ erroDaOrganizacao: "timeout" });
    expect(await funilPelaEtiqueta(db, ORG, ["lead-x"])).toBeNull();
    expect(aviso).toHaveBeenCalledTimes(1);
  });

  it("exceção do banco nunca sobe", async () => {
    const { db } = montarDb({ lancar: true });
    await expect(funilPelaEtiqueta(db, ORG, ["lead-x"])).resolves.toBeNull();
    expect(aviso).toHaveBeenCalledTimes(1);
  });

  it("cliente com a etiqueta do lead também é cliente: vai ao funil dos clientes", async () => {
    const { db, consultas } = montarDb({
      settings: SETTINGS,
      funil: { id: "FC" },
      etapa: { id: "EC" },
    });
    expect(await funilPelaEtiqueta(db, ORG, ["lead-x", "cliente-x"])).toEqual({
      pipelineId: "FC",
      stageId: "EC",
    });
    expect(consultas[1]?.filtros).toMatchObject({ slug: "clientes-x" });
  });
});
