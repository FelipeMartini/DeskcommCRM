/**
 * ETIQUETA PELA FRASE DE ENTRADA.
 *
 * ─── Por que existe ─────────────────────────────────────────────────────────
 *
 * Quem chega por um link de site abre a conversa com um texto pré-preenchido
 * («Vim pelo site da Empresa X…»). Quando UM número atende mais de um negócio,
 * esse texto é o único fio que liga o contato à marca certa — e quem atende o
 * turno depende da etiqueta do contato: o público do agente
 * (`include_tags`/`exclude_tags`, `lib/agent-engine/agent/publico-do-gatilho.ts`)
 * lê `contacts.tags` a cada turno, e «sem etiqueta» PASSA por qualquer exclusão.
 * Etiqueta que só chega depois do turno chega tarde: o agente errado atende a
 * primeira mensagem.
 *
 * Por isso a etiqueta é posta AQUI, na entrada, antes do lead e do despacho do
 * agente (ver `pos-entrada.ts`), por regra fixa e sem modelo de IA. Não depende
 * do motor de regras de automação: ele roda no worker, e a ingestão roda no app.
 *
 * ─── Configuração (por organização, nenhuma migration) ──────────────────────
 *
 *   organizations.settings.etiqueta_por_frase.regras = [
 *     { "frase": "vim pelo site da empresa x", "etiqueta": "lead-x",
 *       "exceto_com": ["cliente-x"] }
 *   ]
 *
 * Sem a chave, nada acontece: o padrão é NÃO etiquetar. A leitura é memoizada
 * por 30 s, o mesmo horizonte dos outros memos da ingestão.
 *
 * ─── Entrada NÃO CONFIÁVEL ──────────────────────────────────────────────────
 *
 * O texto é de quem escreve: dá para digitar, colar ou encaminhar a frase. Então
 * a etiqueta é RÓTULO, nunca permissão — o que ela libera (um agente, um funil)
 * é decidido por quem configurou a regra, e `exceto_com` impede que quem já tem
 * uma etiqueta mais forte (ex.: cliente com contrato) seja rebaixado por colar a
 * frase. A frase é conferida depois de normalizada (sem acento, sem pontuação,
 * minúscula), tem piso de tamanho para não virar «oi» e o texto lido tem teto.
 *
 * ─── Nada aqui pode derrubar a ingestão ─────────────────────────────────────
 *
 * A mensagem do cliente JÁ está gravada quando isto roda. Qualquer falha (a
 * leitura, a configuração torta, o banco) vira log e a ingestão segue.
 */
import { z } from "zod";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

/** Quantas regras uma organização pode ter. */
export const TETO_DE_REGRAS = 20;

/** Etiquetas postas por uma única mensagem (o mesmo teto de dez da ação de automação). */
export const TETO_DE_ETIQUETAS_POR_MENSAGEM = 10;

/** Piso da frase DEPOIS de normalizada: abaixo disso casa com qualquer conversa. */
export const PISO_DA_FRASE = 12;

/** Do texto do cliente só se lê o começo: a frase de um link é curta e vem primeiro. */
export const TETO_DO_TEXTO_LIDO = 2000;

/** Horizonte do memo da configuração. */
export const TTL_DO_MEMO_MS = 30_000;

const NOME_DE_ETIQUETA = /^[a-z0-9][a-z0-9-]{1,48}$/;

const etiquetaSchema = z.string().trim().toLowerCase().regex(NOME_DE_ETIQUETA);

export const regraDeEtiquetaSchema = z
  .object({
    frase: z.string().trim().min(1).max(200),
    etiqueta: etiquetaSchema,
    /** Quem já tem QUALQUER destas etiquetas não recebe a desta regra. */
    exceto_com: z.array(etiquetaSchema).max(10).optional(),
  })
  .strict();

/** Uma regra já validada, com a frase pronta para comparar. */
export interface RegraDeEtiqueta {
  fraseNormalizada: string;
  etiqueta: string;
  exceto_com: readonly string[];
}

/** Sem acento, sem pontuação, minúscula, espaços únicos — a forma em que as frases se comparam. */
export function normalizarParaFrase(valor: string): string {
  return valor
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * As regras de `organizations.settings`. Regra torta é IGNORADA uma a uma (a
 * boa continua valendo); tudo o que não for a forma esperada vira lista vazia.
 */
export function lerRegrasDeEtiqueta(settings: unknown): RegraDeEtiqueta[] {
  if (settings === null || typeof settings !== "object") return [];
  const bloco = (settings as { etiqueta_por_frase?: unknown }).etiqueta_por_frase;
  if (bloco === null || typeof bloco !== "object") return [];
  const brutas = (bloco as { regras?: unknown }).regras;
  if (!Array.isArray(brutas)) return [];
  const saida: RegraDeEtiqueta[] = [];
  for (const bruta of brutas) {
    if (saida.length >= TETO_DE_REGRAS) break;
    const lida = regraDeEtiquetaSchema.safeParse(bruta);
    if (!lida.success) continue;
    const fraseNormalizada = normalizarParaFrase(lida.data.frase);
    if (fraseNormalizada.length < PISO_DA_FRASE) continue;
    saida.push({
      fraseNormalizada,
      etiqueta: lida.data.etiqueta,
      exceto_com: lida.data.exceto_com ?? [],
    });
  }
  return saida;
}

/**
 * As etiquetas que ESTA mensagem merece, dado o que o contato já tem. Pura.
 *
 * Não repete etiqueta que o contato já tem nem entre regras; respeita
 * `exceto_com`; para no teto por mensagem.
 */
export function etiquetasPelaFrase(
  texto: string | null | undefined,
  regras: readonly RegraDeEtiqueta[],
  etiquetasDoContato: readonly string[],
): string[] {
  if (!texto || regras.length === 0) return [];
  const lido = normalizarParaFrase(texto.slice(0, TETO_DO_TEXTO_LIDO));
  if (lido === "") return [];
  const tem = new Set(etiquetasDoContato.map((e) => e.trim().toLowerCase()));
  const saida: string[] = [];
  for (const regra of regras) {
    if (!lido.includes(regra.fraseNormalizada)) continue;
    if (regra.exceto_com.some((e) => tem.has(e))) continue;
    if (tem.has(regra.etiqueta) || saida.includes(regra.etiqueta)) continue;
    saida.push(regra.etiqueta);
    if (saida.length >= TETO_DE_ETIQUETAS_POR_MENSAGEM) break;
  }
  return saida;
}

const _memo = new Map<string, { at: number; regras: RegraDeEtiqueta[] }>();

/** Esvazia o memo. Usado pelos testes e por quem grava a configuração. */
export function esvaziarMemoDasRegras(): void {
  _memo.clear();
}

async function regrasDaOrganizacao(
  admin: Admin,
  organizationId: string,
): Promise<RegraDeEtiqueta[]> {
  const agora = Date.now();
  const emMemo = _memo.get(organizationId);
  if (emMemo && agora - emMemo.at < TTL_DO_MEMO_MS) return emMemo.regras;
  const { data, error } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .maybeSingle();
  // Falha de leitura NÃO é cacheada: a próxima mensagem tenta de novo.
  if (error) throw new Error(error.message);
  const regras = lerRegrasDeEtiqueta((data as { settings?: unknown } | null)?.settings);
  _memo.set(organizationId, { at: agora, regras });
  return regras;
}

export interface EntradaParaEtiqueta {
  organizationId: string;
  contactId: string;
  texto: string | null;
  requestId?: string;
  /** Só para o rastro: por onde a mensagem entrou. */
  origem: string;
}

/**
 * Põe as etiquetas que a frase da mensagem pede. NUNCA lança.
 *
 * O caminho barato vem primeiro: sem regras, ou sem nenhuma frase na mensagem,
 * o contato nem é lido. A junção das etiquetas acontece dentro do banco
 * (`fn_contato_adicionar_etiquetas`, a mesma da ação `add_tag`), então duas
 * mensagens ao mesmo tempo não apagam a etiqueta uma da outra.
 */
export async function aplicarEtiquetaPorFrase(
  admin: Admin,
  entrada: EntradaParaEtiqueta,
): Promise<string[]> {
  try {
    if (!entrada.texto) return [];
    const regras = await regrasDaOrganizacao(admin, entrada.organizationId);
    if (regras.length === 0) return [];
    // Sem a frase em lugar nenhum, o contato não precisa ser lido.
    if (etiquetasPelaFrase(entrada.texto, regras, []).length === 0) return [];

    const { data: contato, error: erroDoContato } = await admin
      .from("contacts")
      .select("tags")
      .eq("organization_id", entrada.organizationId)
      .eq("id", entrada.contactId)
      .maybeSingle();
    if (erroDoContato) throw new Error(erroDoContato.message);
    if (!contato) return [];

    const jaTem = Array.isArray((contato as { tags?: unknown }).tags)
      ? ((contato as { tags: unknown[] }).tags.filter((t) => typeof t === "string") as string[])
      : [];
    const etiquetas = etiquetasPelaFrase(entrada.texto, regras, jaTem);
    if (etiquetas.length === 0) return [];

    const { data, error } = await admin.rpc(
      "fn_contato_adicionar_etiquetas" as never,
      {
        p_org: entrada.organizationId,
        p_contato: entrada.contactId,
        p_etiquetas: etiquetas,
      } as never,
    );
    if (error) throw new Error(error.message);
    const retorno = (data ?? null) as { tags?: unknown; adicionadas?: unknown } | null;
    const adicionadas = Array.isArray(retorno?.adicionadas)
      ? (retorno.adicionadas as unknown[]).map(String)
      : [];
    if (adicionadas.length === 0) return [];

    // O MESMO evento da ação `add_tag` e da tela: as regras «quando um contato ganhar
    // uma etiqueta» (funil, aviso à equipe) enxergam esta etiqueta como qualquer outra.
    const emitido = await admin.rpc(
      "emit_event" as never,
      {
        p_event_type: "contact.tag_added",
        p_entity_kind: "contact",
        p_entity_id: entrada.contactId,
        p_payload: {
          added_tags: adicionadas,
          tags: Array.isArray(retorno?.tags) ? retorno.tags : [],
        },
        p_metadata: { source: "etiqueta_por_frase", request_id: entrada.requestId ?? null },
        p_organization_id: entrada.organizationId,
      } as never,
    );
    if (emitido.error) {
      logger.warn("[etiqueta-por-frase] etiqueta gravada, mas o evento não saiu", {
        organizationId: entrada.organizationId,
        causa: emitido.error.message,
      });
    }

    await audit({
      action: "contact.tags_changed",
      organizationId: entrada.organizationId,
      resourceType: "contact",
      resourceId: entrada.contactId,
      requestId: entrada.requestId ?? `etiqueta-por-frase:${entrada.contactId}`,
      metadata: {
        added_tags: adicionadas,
        origem: entrada.origem,
        actor_type: "system",
        actor_id: "etiqueta-por-frase",
      },
    });
    return adicionadas;
  } catch (err) {
    logger.warn("[etiqueta-por-frase] não foi possível etiquetar pela frase", {
      organizationId: entrada.organizationId,
      causa: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}
