/**
 * FUNIL DE ENTRADA PELA ETIQUETA DO CONTATO.
 *
 * ─── Por que existe ─────────────────────────────────────────────────────────
 *
 * O card de uma conversa nova nasce no funil PADRÃO da organização, ou no funil
 * do NÚMERO por onde ela chegou (`channel_sessions.entry_pipeline_id`), ou no da
 * CAMPANHA. Quando UM número atende mais de um negócio, o número não distingue
 * quem é de qual negócio: o card de um lead do negócio B nasceria no funil do
 * negócio A, e o operador teria de arrastá-lo à mão em todo contato novo. O que
 * distingue é a ETIQUETA do contato, e ela já existe na entrada (por exemplo,
 * posta pela frase do link, `lib/channels/etiqueta-por-frase.ts`).
 *
 * Esta régua põe a etiqueta no caminho do nascimento: «contato com a etiqueta X
 * nasce no funil Y, na etapa Z».
 *
 * ─── Onde entra na ordem ────────────────────────────────────────────────────
 *
 *   campanha que declara funil  >  ESTA  >  funil do número  >  funil padrão
 *
 * Quem já é CLIENTE (pela agenda ou pela venda, `garantirLeadDaConversa`) segue
 * a regra do funil de clientes, como o funil do número já faz: recompra não é
 * captação. E só vale para o card que NASCE: negócio aberto não muda de funil
 * por aqui (o nascimento é idempotente por contato).
 *
 * ─── Configuração (por organização, nenhuma migration) ──────────────────────
 *
 *   organizations.settings.funil_por_etiqueta.regras = [
 *     { "etiqueta": "cliente-x", "funil": "clientes-x", "etapa": "ativo" },
 *     { "etiqueta": "lead-x", "funil": "vendas-x", "etapa": "novo",
 *       "exceto_com": ["cliente-x"] }
 *   ]
 *
 * `funil` e `etapa` são os SLUGS (o nome estável que a tela mostra), não ids:
 * quem configura lê a regra sem consultar o banco. Sem `etapa`, vale a primeira
 * etapa aberta do funil. A primeira regra da lista que casar vence, então a mais
 * específica vem antes. Sem a chave, nada acontece: o padrão é NÃO mexer.
 *
 * ─── Nada aqui pode impedir o card de nascer ────────────────────────────────
 *
 * Funil arquivado ou apagado, etapa que sumiu, regra torta, falha de leitura: o
 * resultado é `null` e o card nasce onde nasceria sem esta régua (log de aviso).
 * Errar o funil é visível e se corrige arrastando; não nascer faria a pessoa
 * sumir do funil.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { logger } from "@/lib/logger";

/** Quantas regras uma organização pode ter. */
export const TETO_DE_REGRAS_DE_FUNIL = 20;

const NOME_DE_ETIQUETA = /^[a-z0-9][a-z0-9-]{1,48}$/;
/** A mesma régua do `check` de slug de funil e de etapa no banco. */
const SLUG = /^[a-z0-9_-]{2,40}$/;

const etiquetaSchema = z.string().trim().toLowerCase().regex(NOME_DE_ETIQUETA);
const slugSchema = z.string().trim().toLowerCase().regex(SLUG);

export const regraDeFunilPorEtiquetaSchema = z
  .object({
    etiqueta: etiquetaSchema,
    funil: slugSchema,
    etapa: slugSchema.optional(),
    /** Quem tem QUALQUER destas etiquetas não é levado ao funil desta regra. */
    exceto_com: z.array(etiquetaSchema).max(10).optional(),
  })
  .strict();

/** Uma regra já validada. */
export interface RegraDeFunilPorEtiqueta {
  etiqueta: string;
  funil: string;
  etapa: string | null;
  exceto_com: readonly string[];
}

/**
 * As regras de `organizations.settings`. Regra torta é IGNORADA uma a uma (a boa
 * continua valendo); tudo o que não for a forma esperada vira lista vazia.
 */
export function lerRegrasDeFunilPorEtiqueta(settings: unknown): RegraDeFunilPorEtiqueta[] {
  if (settings === null || typeof settings !== "object") return [];
  const bloco = (settings as { funil_por_etiqueta?: unknown }).funil_por_etiqueta;
  if (bloco === null || typeof bloco !== "object") return [];
  const brutas = (bloco as { regras?: unknown }).regras;
  if (!Array.isArray(brutas)) return [];
  const saida: RegraDeFunilPorEtiqueta[] = [];
  for (const bruta of brutas) {
    if (saida.length >= TETO_DE_REGRAS_DE_FUNIL) break;
    const lida = regraDeFunilPorEtiquetaSchema.safeParse(bruta);
    if (!lida.success) continue;
    saida.push({
      etiqueta: lida.data.etiqueta,
      funil: lida.data.funil,
      etapa: lida.data.etapa ?? null,
      exceto_com: lida.data.exceto_com ?? [],
    });
  }
  return saida;
}

/**
 * A regra que vale para estas etiquetas: a PRIMEIRA da lista cuja etiqueta o
 * contato tem e cujas exceções ele não tem. Etiqueta se compara sem caixa e sem
 * espaço nas pontas (é assim que a tela as grava).
 */
export function regraDasEtiquetas(
  regras: readonly RegraDeFunilPorEtiqueta[],
  tagsDoContato: readonly string[],
): RegraDeFunilPorEtiqueta | null {
  if (regras.length === 0 || tagsDoContato.length === 0) return null;
  const tags = new Set(tagsDoContato.map((tag) => tag.trim().toLowerCase()));
  for (const regra of regras) {
    if (!tags.has(regra.etiqueta)) continue;
    if (regra.exceto_com.some((excecao) => tags.has(excecao))) continue;
    return regra;
  }
  return null;
}

/** O destino do card: o funil e a etapa onde ele nasce. */
export interface DestinoPelaEtiqueta {
  pipelineId: string;
  stageId: string;
}

/**
 * O funil de entrada que as etiquetas do contato pedem, ou `null` (siga como
 * hoje). Nunca lança.
 *
 * ⚠️ O CAMINHO COMUM NÃO PAGA NADA: contato sem etiqueta sai antes de qualquer
 * consulta. Quem tem etiqueta paga a leitura das regras (uma linha de
 * `organizations`), e só quem CASA uma regra paga as duas consultas de funil e
 * etapa. Isto roda uma vez por card que nasce, nunca por mensagem.
 */
export async function funilPelaEtiqueta(
  db: SupabaseClient,
  organizationId: string,
  tagsDoContato: readonly string[],
): Promise<DestinoPelaEtiqueta | null> {
  if (tagsDoContato.length === 0) return null;
  try {
    const { data, error } = await db
      .from("organizations")
      .select("settings")
      .eq("id", organizationId)
      .maybeSingle();
    if (error) {
      logger.warn("[funil-por-etiqueta] leitura das regras falhou; usando o funil de sempre", {
        organization_id: organizationId,
        error: error.message,
      });
      return null;
    }
    const regra = regraDasEtiquetas(
      lerRegrasDeFunilPorEtiqueta((data as { settings?: unknown } | null)?.settings),
      tagsDoContato,
    );
    if (!regra) return null;

    const { data: funil } = await db
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("slug", regra.funil)
      .eq("is_archived", false)
      .maybeSingle();
    const pipelineId = (funil as { id?: string } | null)?.id ?? null;
    if (!pipelineId) {
      logger.warn(
        "[funil-por-etiqueta] funil da regra não existe ou foi arquivado; usando o de sempre",
        {
          organization_id: organizationId,
          etiqueta: regra.etiqueta,
          funil: regra.funil,
        },
      );
      return null;
    }

    // Um card não nasce fechado: a etapa nunca é a de ganho nem a de perda.
    let consulta = db
      .from("crm_stages")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("pipeline_id", pipelineId)
      .eq("is_archived", false)
      .eq("is_won", false)
      .eq("is_lost", false);
    consulta = regra.etapa
      ? consulta.eq("slug", regra.etapa)
      : consulta.order("position", { ascending: true }).limit(1);
    const { data: etapa } = await consulta.maybeSingle();
    const stageId = (etapa as { id?: string } | null)?.id ?? null;
    if (!stageId) {
      logger.warn(
        "[funil-por-etiqueta] etapa da regra não existe ou não serve; usando o funil de sempre",
        {
          organization_id: organizationId,
          etiqueta: regra.etiqueta,
          funil: regra.funil,
          etapa: regra.etapa ?? "(primeira)",
        },
      );
      return null;
    }
    return { pipelineId, stageId };
  } catch (err) {
    logger.warn("[funil-por-etiqueta] falha inesperada; usando o funil de sempre", {
      organization_id: organizationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
    return null;
  }
}
