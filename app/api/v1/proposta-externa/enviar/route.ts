/**
 * POST /api/v1/proposta-externa/enviar — um site de fora manda UMA proposta comercial
 * por WhatsApp com uma chave que só sabe fazer isso (`proposta_externa:enviar`).
 *
 * Irmã de `cobranca-externa/enviar`: mesmo corpo `{ phone_number, body, document? }`,
 * mesmo cabeçalho `Idempotency-Key: <uuid>`, mesma conferência de link e de endereço do
 * PDF (https, domínio da lista da organização, sem IP, porta nem fragmento; o CRM não
 * baixa nem guarda o arquivo). O que muda: escopo próprio, a configuração
 * `settings.proposta_externa` (etiqueta e domínios), o teto de 5 por chave em 24 horas e
 * a resposta, `{ data: { message_id, status, conversation_id } }`. O `conversation_id`
 * existe para o site montar o endereço da conversa; abri-la exige entrar no CRM, e nenhum
 * outro dado do contato ou da conversa volta. Só `status: "sent"` é envio; `failed` não
 * se reenvia com a mesma chave (uma tentativa nova usa outra `Idempotency-Key`).
 *
 * O que a rota recusa, sempre antes de gravar a mensagem: organização sem configuração,
 * link ou endereço de PDF fora dos domínios, contato sem a etiqueta de aprovação (ela NÃO
 * cria nem etiqueta contato), teto diário e canal fora do ar. Nada fica em fila: proposta
 * que sai horas depois, sem ninguém saber, é pior que a recusa. Cada mensagem, com ou sem
 * PDF, conta UMA vez no teto.
 *
 * A resposta do cliente a uma proposta é de gente: como na cobrança, o contato fica em
 * «Sempre atendimento humano» antes do envio, e a IA não negocia preço nem potência.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { chaveDaRequisicao, comIdempotencia } from "@/lib/api/idempotency";
import { ApiError } from "@/lib/api/types";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { encontrarContatoPorTelefone } from "@/lib/channels/contato-por-telefone";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { openSharedContactConversation } from "@/lib/messaging/open-shared-contact-conversation";
import {
  depsDoRitmo,
  registrarEnvioPorToken,
  segurarEnvioPorToken,
} from "@/lib/messaging/ritmo-do-envio-por-token";
import {
  ESCOPO_PROPOSTA_EXTERNA,
  MARCA_DA_CHAVE_NA_MENSAGEM,
  MARCA_DO_PEDIDO_NA_MENSAGEM,
  TETO_DIARIO_POR_CHAVE,
  TIPO_DO_DOCUMENTO,
  corpoDaPropostaSchema,
  corpoDoRecibo,
  enderecoDoDocumento,
  lerConfiguracaoDaProposta,
  linksPermitidos,
} from "@/lib/proposta-externa/regras";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const ENDPOINT = "POST /api/v1/proposta-externa/enviar";

type Resultado = { message_id: string; status: string; conversation_id: string };

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "proposta_externa",
    role: "agent",
    scope: ESCOPO_PROPOSTA_EXTERNA,
  });
  if (!authz.ok) return authz.response;
  // Porta de integração: pela tela se envia pela caixa de entrada. Escrito pelo lado positivo
  // (`=== "api_token"`): um guarda por exclusão deixaria passar o ator `module`
  // (`tests/unit/ator-modulo-nao-vira-pessoa.test.ts`).
  const actor = authz.via === "token" && authz.actor.type === "api_token" ? authz.actor : null;
  if (!actor) {
    return fail("forbidden", "Esta rota aceita só a chave de uma integração.", 403, { requestId });
  }
  const { organizationId } = authz;
  const tokenId = actor.id;

  const teto = await tetoDeEscritaDoToken(authz, "proposta_externa", requestId);
  if (teto) return teto;

  // Obrigatória aqui: sem ela, uma retentativa do site manda a proposta duas vezes.
  const chave = chaveDaRequisicao(req);
  if (chave === null || !z.string().uuid().safeParse(chave).success) {
    return fail("validation_error", "Idempotency-Key (UUID) é obrigatória.", 400, { requestId });
  }

  const lido = corpoDaPropostaSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail(
      "validation_failed",
      "Corpo inválido: envie só phone_number, body e, se houver PDF, document { url, filename }.",
      422,
      {
        requestId,
        details: { campos: lido.error.issues.map((i) => i.path.join(".")) },
      },
    );
  }
  const corpo = lido.data;
  const admin = createAdminClient();

  const recusar = (status: number, codigo: string, mensagem: string): never => {
    throw new ApiError(status, codigo, undefined, requestId, mensagem);
  };
  // Contato inexistente e contato sem aprovação dão a MESMA resposta: a chave não
  // pode servir para descobrir quem está no CRM.
  const naoAprovado = () => recusar(403, "forbidden", "Contato não aprovado para proposta.");

  // Nada desta porta fica em fila: a fila reenviaria depois, com prévia de link e
  // sem o site saber. Vira falha registrada.
  const falharSeNaFila = async (messageId: string, status: string): Promise<string> => {
    if (status !== "queued") return status;
    const { error } = await admin
      .from("messages")
      .update({
        status: "failed",
        error_code: "proposta_externa_nao_enviada",
        error_message:
          "Não enviada: o WhatsApp não estava pronto. Envie de novo pelo sistema de origem.",
      })
      .eq("organization_id", organizationId)
      .eq("id", messageId)
      .eq("status", "queued");
    return error ? status : "failed";
  };

  const enviar = async (): Promise<Resultado> => {
    // A reserva da `Idempotency-Key` é liberada quando o pedido dá erro e vence se o
    // processo morre; a mensagem fica. Se ela já existe, não se envia outra.
    const { data: anterior, error: erroDoAnterior } = await admin
      .from("messages")
      .select("id, status, conversation_id")
      .eq("organization_id", organizationId)
      .eq(`metadata->>${MARCA_DA_CHAVE_NA_MENSAGEM}`, tokenId)
      .eq(`metadata->>${MARCA_DO_PEDIDO_NA_MENSAGEM}`, chave)
      .limit(1)
      .maybeSingle();
    if (erroDoAnterior) recusar(500, "internal_error", "Não foi possível conferir o pedido.");
    const jaExiste = anterior as { id: string; status: string; conversation_id: string } | null;
    if (jaExiste) {
      return {
        message_id: jaExiste.id,
        status: await falharSeNaFila(jaExiste.id, jaExiste.status),
        conversation_id: jaExiste.conversation_id,
      };
    }

    const { data: org, error: erroDaOrg } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", organizationId)
      .maybeSingle();
    if (erroDaOrg) recusar(500, "internal_error", "Não foi possível ler a configuração.");
    const config = lerConfiguracaoDaProposta((org as { settings?: unknown } | null)?.settings);
    if (!config)
      return recusar(403, "forbidden", "Proposta externa não configurada nesta organização.");

    if (!linksPermitidos(corpo.body, config.dominios)) {
      recusar(
        422,
        "validation_failed",
        "O texto tem link ou endereço fora dos domínios permitidos.",
      );
    }

    // O PDF: o endereço sai NORMALIZADO daqui, e é esse que o envio usa. Antes de
    // qualquer efeito (contato, conversa, trava): recusar depois de mexer não é recusar.
    const enderecoDoPdf = corpo.document
      ? enderecoDoDocumento(corpo.document.url, config.dominios)
      : null;
    if (corpo.document && !enderecoDoPdf) {
      return recusar(
        422,
        "validation_failed",
        "O endereço do documento precisa ser https, de um domínio permitido, sem porta, IP nem fragmento.",
      );
    }

    const achado = await encontrarContatoPorTelefone(admin, organizationId, corpo.phone_number);
    if (!achado) return naoAprovado();
    const { data: contato, error: erroDoContato } = await admin
      .from("contacts")
      .select("tags, is_blocked, is_personal, is_anonymized")
      .eq("organization_id", organizationId)
      .eq("id", achado.id)
      .maybeSingle();
    if (erroDoContato) recusar(500, "internal_error", "Não foi possível conferir o contato.");
    const ficha = contato as {
      tags: string[] | null;
      is_blocked: boolean | null;
      is_personal: boolean | null;
      is_anonymized: boolean | null;
    } | null;
    if (
      !ficha ||
      !ficha.tags?.includes(config.etiqueta) ||
      ficha.is_blocked ||
      ficha.is_personal ||
      ficha.is_anonymized
    ) {
      return naoAprovado();
    }
    // O envio sai para o número PRINCIPAL da ficha: pedido por um secundário
    // mandaria a proposta para um número diferente do que o site informou.
    if (achado.achado_pelo_extra) {
      return recusar(
        409,
        "state_conflict",
        "Este é um número secundário na ficha. Use o principal.",
      );
    }

    // Teto lido do banco, que não zera quando o Redis reinicia. Falha fechada.
    const desde = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count, error: erroDoTeto } = await admin
      .from("messages")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .eq(`metadata->>${MARCA_DA_CHAVE_NA_MENSAGEM}`, tokenId)
      .gte("created_at", desde);
    if (erroDoTeto || count === null)
      recusar(500, "internal_error", "Não foi possível conferir o teto diário.");
    if ((count ?? 0) >= TETO_DIARIO_POR_CHAVE) {
      recusar(429, "rate_limited", "Teto diário de propostas desta chave atingido.");
    }

    let conversationId: string;
    try {
      // O telefone vai junto para a escolha do canal preferir um que disca número.
      const aberta = await openSharedContactConversation(admin, organizationId, {
        contact_id: achado.id,
        phone_number: corpo.phone_number,
      });
      conversationId = aberta.conversation_id;
    } catch (err) {
      const motivo = err instanceof Error ? err.message : "open_failed";
      if (motivo === "session_not_found" || motivo === "session_unavailable") {
        return recusar(409, "state_conflict", "O WhatsApp está fora do ar. Tente mais tarde.");
      }
      if (motivo === "contact_personal") return naoAprovado();
      // 4xx de propósito: 5xx faz o site repetir o pedido, e este não muda sozinho.
      if (motivo === "numero_sem_whatsapp" || motivo === "invalid_phone") {
        return recusar(422, "validation_failed", "Este número não recebe mensagens no WhatsApp.");
      }
      return recusar(500, "internal_error", "Não foi possível abrir a conversa.");
    }

    const { data: conversa, error: erroDaConversa } = await admin
      .from("conversations")
      .select("channel_sessions:channel_session_id(status)")
      .eq("organization_id", organizationId)
      .eq("id", conversationId)
      .maybeSingle();
    const canal = (conversa as { channel_sessions?: { status?: string | null } | null } | null)
      ?.channel_sessions;
    if (erroDaConversa || canal?.status !== "WORKING") {
      recusar(409, "state_conflict", "O WhatsApp está fora do ar. Tente mais tarde.");
    }

    // A resposta a uma proposta é de gente: a IA não negocia preço nem potência. Antes do
    // envio, para não haver janela.
    const { error: erroDaTrava } = await admin
      .from("contacts")
      .update({ force_human: true })
      .eq("organization_id", organizationId)
      .eq("id", achado.id);
    if (erroDaTrava) recusar(500, "internal_error", "Não foi possível preparar o contato.");

    // O mesmo freio anti-banimento do envio comum (espaçamento e teto do número).
    const ritmo = await depsDoRitmo(admin);
    const segurado = await segurarEnvioPorToken(ritmo, {
      organizationId,
      conversationId,
      requestId,
    });

    const metadata = {
      [MARCA_DA_CHAVE_NA_MENSAGEM]: tokenId,
      [MARCA_DO_PEDIDO_NA_MENSAGEM]: chave,
    };
    // O PDF sai como `document` por `media_url`: o handler passa a guarda anti-SSRF
    // (DNS contra rede interna) antes de a linha existir, e o WhatsApp baixa o
    // arquivo. O tipo é fixo; o nome é o que o cliente vê.
    const message = await sendMessageHandler(
      admin,
      { organization_id: organizationId, actor, requestId, semPreviaDeLink: true },
      corpo.document && enderecoDoPdf
        ? {
            conversation_id: conversationId,
            type: "document",
            body: corpo.body,
            media_url: enderecoDoPdf,
            media_mime: TIPO_DO_DOCUMENTO,
            media_filename: corpo.document.filename,
            metadata,
          }
        : { conversation_id: conversationId, type: "text", body: corpo.body, metadata },
    );
    // A mensagem já saiu: falha de contabilidade não pode virar erro do pedido.
    await registrarEnvioPorToken(ritmo, organizationId, segurado, message.status).catch(
      (erro: unknown) => {
        logger.warn("proposta_externa: envio não contado no ritmo", {
          organization_id: organizationId,
          message_id: message.id,
          motivo: erro instanceof Error ? erro.message : "erro_desconhecido",
        });
      },
    );

    const status = await falharSeNaFila(message.id, message.status);

    await audit({
      action: "message.external_proposal_sent",
      actorUserId: null,
      actorApiTokenId: tokenId,
      organizationId,
      resourceType: "message",
      resourceId: message.id,
      requestId,
      metadata: { status, com_documento: Boolean(corpo.document) },
    });
    return { message_id: message.id, status, conversation_id: conversationId };
  };

  try {
    const desfecho = await comIdempotencia<Resultado>({
      db: admin,
      organizationId,
      endpoint: ENDPOINT,
      chave,
      // Sem a query do PDF: a assinatura muda a cada tentativa e não pode virar conflito.
      corpo: corpoDoRecibo(corpo),
      executar: async () => ({ resposta: await enviar(), status: 201 }),
    });
    if (desfecho.tipo === "conflito") {
      return fail("idempotency_conflict", "Idempotency-Key já usada com outro corpo.", 409, {
        requestId,
      });
    }
    if (desfecho.tipo === "em_curso") {
      return fail("idempotency_in_progress", "O mesmo pedido ainda está em andamento.", 409, {
        requestId,
      });
    }
    // Recibo novo e repetido respondem igual: 201 com o mesmo corpo.
    return ok(desfecho.resposta, { status: 201, requestId });
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }
}
