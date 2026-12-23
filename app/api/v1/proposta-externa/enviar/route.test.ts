/**
 * A proposta externa só sai quando TUDO confere. Cada recusa aqui também prova que
 * `sendMessageHandler` não foi chamado: recusar depois de enviar não é recusar.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { openSharedContactConversation } from "@/lib/messaging/open-shared-contact-conversation";

import { POST } from "./route";

// O que o recibo da `Idempotency-Key` recebeu para comparar, em cada pedido.
const recibos = vi.hoisted(() => ({ corpos: [] as Array<Record<string, unknown>> }));

vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: vi.fn() }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(),
}));
vi.mock("@/lib/api/idempotency", () => ({
  chaveDaRequisicao: (req: Request) => req.headers.get("idempotency-key"),
  comIdempotencia: async ({
    corpo,
    executar,
  }: {
    corpo: Record<string, unknown>;
    executar: () => Promise<{ resposta: unknown }>;
  }) => {
    recibos.corpos.push(corpo);
    return { tipo: "executou", ...(await executar()) };
  },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/messaging/open-shared-contact-conversation", () => ({
  openSharedContactConversation: vi.fn(),
}));
vi.mock("@/lib/messaging/ritmo-do-envio-por-token", () => ({
  depsDoRitmo: vi.fn(async () => ({})),
  segurarEnvioPorToken: vi.fn(async () => null),
  registrarEnvioPorToken: vi.fn(async () => {}),
}));
vi.mock("@/lib/channels/contato-por-telefone", () => ({
  encontrarContatoPorTelefone: vi.fn(async () => mundo.achado),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFake() }));

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const ID_DA_CHAVE = "aaaaaaaa-2222-4000-8000-000000000002";
const CONTATO = "aaaaaaaa-5555-4000-8000-000000000009";
const PEDIDO_UNICO = "aaaaaaaa-7777-4000-8000-000000000007";

type Escrita = { tabela: string; valores: Record<string, unknown> };

const mundo = {
  achado: null as null | { id: string; phone_number: string; achado_pelo_extra?: boolean },
  settings: {} as unknown,
  contato: {} as Record<string, unknown>,
  enviadasEm24h: 0 as number | null,
  statusDoCanal: "WORKING",
  escritas: [] as Escrita[],
  jaEnviada: null as null | { id: string; status: string; conversation_id: string },
};

function clienteFake() {
  return {
    from(tabela: string) {
      let escrita: Record<string, unknown> | null = null;
      let contagem = false;
      const cadeia = {
        select: (_colunas: string, opcoes?: { head?: boolean }) => {
          contagem = Boolean(opcoes?.head);
          return cadeia;
        },
        update: (valores: Record<string, unknown>) => {
          escrita = valores;
          mundo.escritas.push({ tabela, valores });
          return cadeia;
        },
        eq: () => cadeia,
        gte: () => cadeia,
        limit: () => cadeia,
        maybeSingle: async () => ({
          error: null,
          data:
            tabela === "organizations"
              ? { settings: mundo.settings }
              : tabela === "contacts"
                ? mundo.contato
                : tabela === "messages"
                  ? mundo.jaEnviada
                  : { channel_sessions: { status: mundo.statusDoCanal } },
        }),
        then: (resolve: (v: unknown) => unknown) =>
          resolve(
            contagem && !escrita
              ? { count: mundo.enviadasEm24h, error: null }
              : { data: null, error: null },
          ),
      };
      return cadeia;
    },
  };
}

function pedido(corpo: unknown, idDoPedido: string | null = PEDIDO_UNICO): NextRequest {
  return new NextRequest("http://crm.test/api/v1/proposta-externa/enviar", {
    method: "POST",
    headers: {
      authorization: "Bearer dsk_teste",
      "content-type": "application/json",
      ...(idDoPedido ? { "idempotency-key": idDoPedido } : {}),
    },
    body: JSON.stringify(corpo),
  });
}

const CORPO = {
  phone_number: "+5511999990000",
  body: "Sua proposta: https://loja.example.com/p/abc",
};

const PDF = {
  url: "https://loja.example.com/api/anexo/abc?exp=1&sig=xyz",
  filename: "proposta-2026-12.pdf",
};
const CORPO_COM_PDF = { ...CORPO, body: "Sua proposta de energia solar", document: PDF };

beforeEach(() => {
  vi.clearAllMocks();
  recibos.corpos.length = 0;
  mundo.achado = { id: CONTATO, phone_number: "+5511999990000" };
  mundo.settings = {
    proposta_externa: { etiqueta: "aprovado", dominios: ["loja.example.com"] },
  };
  mundo.contato = {
    tags: ["aprovado"],
    is_blocked: false,
    is_personal: false,
    is_anonymized: false,
  };
  mundo.enviadasEm24h = 0;
  mundo.statusDoCanal = "WORKING";
  mundo.escritas = [];
  mundo.jaEnviada = null;
  vi.mocked(resolveAuthDual).mockResolvedValue({
    ok: true,
    via: "token",
    organizationId: ORG,
    actor: { type: "api_token", id: ID_DA_CHAVE, role: "agent" },
    supabase: {} as never,
    scopes: ["proposta_externa:enviar"],
    apiTokenId: ID_DA_CHAVE,
  });
  vi.mocked(tetoDeEscritaDoToken).mockResolvedValue(null);
  vi.mocked(openSharedContactConversation).mockResolvedValue({
    conversation_id: "conv-1",
    contact_id: CONTATO,
  });
  vi.mocked(sendMessageHandler).mockResolvedValue({ id: "msg-1", status: "sent" } as never);
});

describe("POST /api/v1/proposta-externa/enviar", () => {
  it("envia sem prévia de link, marca a chave e devolve só id, status e a conversa", async () => {
    const res = await POST(pedido(CORPO));

    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({
      message_id: "msg-1",
      status: "sent",
      conversation_id: "conv-1",
    });
    expect(vi.mocked(resolveAuthDual).mock.calls[0]![1]).toMatchObject({
      resource: "proposta_externa",
      scope: "proposta_externa:enviar",
    });
    const [, ctx, entrada] = vi.mocked(sendMessageHandler).mock.calls[0]!;
    expect(ctx).toMatchObject({ organization_id: ORG, semPreviaDeLink: true });
    expect(entrada).toMatchObject({
      type: "text",
      body: CORPO.body,
      metadata: { proposta_externa_token_id: ID_DA_CHAVE, proposta_externa_pedido: PEDIDO_UNICO },
    });
    expect(mundo.escritas).toContainEqual({ tabela: "contacts", valores: { force_human: true } });
  });

  it("audita com a ação da proposta, não a da cobrança", async () => {
    await POST(pedido(CORPO));

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "message.external_proposal_sent",
        actorApiTokenId: ID_DA_CHAVE,
        resourceId: "msg-1",
      }),
    );
  });

  it("a marca da cobrança não vai na mensagem: os dois tetos não se misturam", async () => {
    await POST(pedido(CORPO));

    const [, , entrada] = vi.mocked(sendMessageHandler).mock.calls[0]!;
    expect(JSON.stringify(entrada)).not.toContain("cobranca_externa");
  });

  it.each<[string, () => void, number]>([
    ["organização sem configuração de proposta", () => void (mundo.settings = {}), 403],
    [
      "organização só com a configuração da cobrança",
      () =>
        void (mundo.settings = {
          cobranca_externa: { etiqueta: "aprovado", dominios: ["loja.example.com"] },
        }),
      403,
    ],
    ["telefone que não está no CRM", () => void (mundo.achado = null), 403],
    ["contato sem a etiqueta", () => void (mundo.contato.tags = ["outra"]), 403],
    ["contato bloqueado", () => void (mundo.contato.is_blocked = true), 403],
    ["contato pessoal", () => void (mundo.contato.is_personal = true), 403],
    ["contato anonimizado", () => void (mundo.contato.is_anonymized = true), 403],
    [
      "número secundário da ficha",
      () => void (mundo.achado = { id: CONTATO, phone_number: "x", achado_pelo_extra: true }),
      409,
    ],
    ["teto diário atingido", () => void (mundo.enviadasEm24h = 5), 429],
    ["teto que não se consegue ler", () => void (mundo.enviadasEm24h = null), 500],
    ["canal fora do ar", () => void (mundo.statusDoCanal = "STOPPED"), 409],
  ])("recusa %s sem enviar", async (_caso, preparar, status) => {
    preparar();

    const res = await POST(pedido(CORPO));

    expect(res.status).toBe(status);
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("o teto é de 5: a quinta passa e a sexta não", async () => {
    mundo.enviadasEm24h = 4;
    expect((await POST(pedido(CORPO))).status).toBe(201);

    vi.mocked(sendMessageHandler).mockClear();
    mundo.enviadasEm24h = 5;
    expect((await POST(pedido(CORPO))).status).toBe(429);
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("recusa link de fora dos domínios sem enviar", async () => {
    const res = await POST(pedido({ ...CORPO, body: "Veja em https://outra.example.net/p" }));

    expect(res.status).toBe(422);
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("exige Idempotency-Key", async () => {
    const res = await POST(pedido(CORPO, null));

    expect(res.status).toBe(400);
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("recusa campo a mais no corpo", async () => {
    const res = await POST(pedido({ ...CORPO, channel_session_id: "x" }));

    expect(res.status).toBe(422);
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("recusa a sessão de navegador", async () => {
    vi.mocked(resolveAuthDual).mockResolvedValue({
      ok: true,
      via: "session",
      organizationId: ORG,
      actor: { type: "user", id: "u" },
      supabase: {} as never,
    });

    const res = await POST(pedido(CORPO));

    expect(res.status).toBe(403);
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it.each([
    ["sent", "sent"],
    ["queued", "failed"],
  ])(
    "pedido que já virou mensagem (%s) devolve o recibo e a conversa, sem enviar de novo",
    async (gravado, devolvido) => {
      mundo.jaEnviada = { id: "msg-0", status: gravado, conversation_id: "conv-0" };
      mundo.enviadasEm24h = 5;

      const res = await POST(pedido(CORPO));

      expect(res.status).toBe(201);
      expect((await res.json()).data).toEqual({
        message_id: "msg-0",
        status: devolvido,
        conversation_id: "conv-0",
      });
      expect(sendMessageHandler).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["numero_sem_whatsapp", 422],
    ["invalid_phone", 422],
    ["session_unavailable", 409],
    ["contact_personal", 403],
    ["erro_qualquer", 500],
  ])("falha ao abrir a conversa (%s) responde %i e não envia", async (motivo, status) => {
    vi.mocked(openSharedContactConversation).mockRejectedValue(new Error(motivo));

    const res = await POST(pedido(CORPO));

    expect(res.status).toBe(status);
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  describe("com PDF", () => {
    it("envia como documento: legenda, nome, tipo fixo e a mesma marca da chave", async () => {
      const res = await POST(pedido(CORPO_COM_PDF));

      expect(res.status).toBe(201);
      expect((await res.json()).data).toEqual({
        message_id: "msg-1",
        status: "sent",
        conversation_id: "conv-1",
      });
      const [, ctx, entrada] = vi.mocked(sendMessageHandler).mock.calls[0]!;
      expect(ctx).toMatchObject({ organization_id: ORG, semPreviaDeLink: true });
      expect(entrada).toEqual({
        conversation_id: "conv-1",
        type: "document",
        body: CORPO_COM_PDF.body,
        media_url: PDF.url,
        media_mime: "application/pdf",
        media_filename: "proposta-2026-12.pdf",
        metadata: { proposta_externa_token_id: ID_DA_CHAVE, proposta_externa_pedido: PEDIDO_UNICO },
      });
      expect(mundo.escritas).toContainEqual({ tabela: "contacts", valores: { force_human: true } });
    });

    it("o endereço vai ao envio normalizado, o mesmo que a lista de domínios conferiu", async () => {
      await POST(
        pedido({
          ...CORPO_COM_PDF,
          document: { ...PDF, url: "https://LOJA.example.com:443/api/anexo/abc?sig=xyz" },
        }),
      );

      const [, , entrada] = vi.mocked(sendMessageHandler).mock.calls[0]!;
      expect(entrada).toMatchObject({
        media_url: "https://loja.example.com/api/anexo/abc?sig=xyz",
      });
    });

    it.each([
      ["http", "http://loja.example.com/a.pdf"],
      ["de outro domínio", "https://outra.example.net/a.pdf"],
      ["com usuário", "https://u:s@loja.example.com/a.pdf"],
      ["com porta", "https://loja.example.com:8443/a.pdf"],
      ["com fragmento", "https://loja.example.com/a.pdf#x"],
      ["de IP", "https://203.0.113.9/a.pdf"],
      ["do servidor interno", "https://10.1.1.4/a.pdf"],
    ])("recusa o endereço %s antes de qualquer efeito", async (_caso, url) => {
      const res = await POST(pedido({ ...CORPO_COM_PDF, document: { ...PDF, url } }));

      expect(res.status).toBe(422);
      expect(sendMessageHandler).not.toHaveBeenCalled();
      expect(openSharedContactConversation).not.toHaveBeenCalled();
      expect(mundo.escritas).toEqual([]);
    });

    it("a legenda também só leva link de domínio permitido", async () => {
      const res = await POST(
        pedido({ ...CORPO_COM_PDF, body: "Veja em https://outra.example.net/p" }),
      );

      expect(res.status).toBe(422);
      expect(sendMessageHandler).not.toHaveBeenCalled();
    });

    it.each([
      ["campo a mais no documento", { ...PDF, mime: "text/html" }],
      ["nome que não é PDF", { ...PDF, filename: "proposta.html" }],
      ["sem endereço", { filename: "proposta.pdf" }],
    ])("recusa %s", async (_caso, document) => {
      const res = await POST(pedido({ ...CORPO_COM_PDF, document }));

      expect(res.status).toBe(422);
      expect(sendMessageHandler).not.toHaveBeenCalled();
    });

    it("a recusa do envio por endereço interno chega como 422, e a mensagem não existe", async () => {
      vi.mocked(sendMessageHandler).mockRejectedValue(
        new ApiError(422, "unsafe_media_url", undefined, "rid", "media_url recusada."),
      );

      const res = await POST(pedido(CORPO_COM_PDF));

      expect(res.status).toBe(422);
      expect((await res.json()).error.code).toBe("unsafe_media_url");
    });

    it.each([
      ["failed", "failed"],
      ["queued", "failed"],
    ])("PDF que o canal devolve %s volta %s, nunca em fila", async (devolvido, esperado) => {
      vi.mocked(sendMessageHandler).mockResolvedValue({ id: "msg-1", status: devolvido } as never);

      const res = await POST(pedido(CORPO_COM_PDF));

      expect(res.status).toBe(201);
      expect((await res.json()).data).toEqual({
        message_id: "msg-1",
        status: esperado,
        conversation_id: "conv-1",
      });
    });

    it("o recibo da chave compara o pedido sem a assinatura do endereço", async () => {
      await POST(pedido(CORPO_COM_PDF));
      await POST(
        pedido({
          ...CORPO_COM_PDF,
          document: { ...PDF, url: "https://loja.example.com/api/anexo/abc?exp=2&sig=outra" },
        }),
      );

      expect(recibos.corpos).toHaveLength(2);
      expect(recibos.corpos[0]).toEqual(recibos.corpos[1]);
      expect(recibos.corpos[0]).toMatchObject({
        document: { url: "https://loja.example.com/api/anexo/abc" },
      });
    });

    it("com o teto atingido o PDF também é recusado, como o texto", async () => {
      mundo.enviadasEm24h = 5;

      const res = await POST(pedido(CORPO_COM_PDF));

      expect(res.status).toBe(429);
      expect(sendMessageHandler).not.toHaveBeenCalled();
    });
  });

  it("mensagem que ficaria na fila vira falha, para não sair depois", async () => {
    vi.mocked(sendMessageHandler).mockResolvedValue({ id: "msg-1", status: "queued" } as never);

    const res = await POST(pedido(CORPO));

    expect((await res.json()).data).toEqual({
      message_id: "msg-1",
      status: "failed",
      conversation_id: "conv-1",
    });
    expect(mundo.escritas).toContainEqual(
      expect.objectContaining({
        tabela: "messages",
        valores: expect.objectContaining({
          status: "failed",
          error_code: "proposta_externa_nao_enviada",
        }),
      }),
    );
  });
});
