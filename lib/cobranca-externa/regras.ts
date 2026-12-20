/**
 * Cobrança enviada por um site de fora, por chave restrita: as regras puras.
 *
 * A chave (`cobranca_externa:enviar`) não dá acesso a nada além de
 * `POST /api/v1/cobranca-externa/enviar`, e mesmo ali só envia para contato que
 * um administrador aprovou com uma etiqueta, só com link de domínio conhecido e
 * com teto diário. O que é de cada organização (a etiqueta e os domínios) mora em
 * `organizations.settings.cobranca_externa`; sem essa configuração, nada sai.
 */
import { z } from "zod";

/** Escopo da chave restrita. Nunca é atendido por `mcp:*` nem o substitui. */
export const ESCOPO_COBRANCA_EXTERNA = "cobranca_externa:enviar";

/** Mensagens por chave em 24 horas. */
export const TETO_DIARIO_POR_CHAVE = 20;

/** Chave em `messages.metadata` que conta o teto e diz de onde a mensagem veio. */
export const MARCA_DA_CHAVE_NA_MENSAGEM = "cobranca_externa_token_id";

/** A `Idempotency-Key` do pedido, gravada na mensagem: a segunda trava contra cobrar duas vezes. */
export const MARCA_DO_PEDIDO_NA_MENSAGEM = "cobranca_externa_pedido";

/**
 * Tamanho do texto. Cobrança é curta; o teto baixo impede usar a porta como
 * canal de propaganda.
 */
export const TAMANHO_MAXIMO_DO_TEXTO = 1000;

/**
 * Tipo do anexo. Só PDF, e fixo: a porta existe para o demonstrativo e a conta, não
 * para mídia em geral. O tipo não vem do corpo, para ninguém declarar um arquivo
 * como outra coisa.
 */
export const TIPO_DO_DOCUMENTO = "application/pdf";

/** Endereço do anexo, com a query da assinatura. */
export const TAMANHO_MAXIMO_DO_ENDERECO = 2048;

/** Nome que o cliente vê no WhatsApp, com o `.pdf`. */
export const TAMANHO_MAXIMO_DO_NOME_DO_ARQUIVO = 100;

// Letra ou número na frente, depois letras, números, espaço e `. _ ( ) -`, e `.pdf`
// no fim. Sem barra nem barra invertida: o nome não vira caminho.
const NOME_DE_PDF = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]*\.pdf$/iu;

/** O PDF que acompanha a cobrança. O CRM não baixa nem guarda o arquivo. */
export const documentoDaCobrancaSchema = z
  .object({
    url: z.string().trim().min(12).max(TAMANHO_MAXIMO_DO_ENDERECO).url(),
    filename: z.string().trim().min(5).max(TAMANHO_MAXIMO_DO_NOME_DO_ARQUIVO).regex(NOME_DE_PDF),
  })
  .strict();

export const corpoDaCobrancaSchema = z
  .object({
    phone_number: z.string().trim().min(8).max(32),
    /** O texto, ou a legenda do PDF quando há `document`. */
    body: z.string().trim().min(1).max(TAMANHO_MAXIMO_DO_TEXTO),
    document: documentoDaCobrancaSchema.optional(),
  })
  .strict();

export type CorpoDaCobranca = z.infer<typeof corpoDaCobrancaSchema>;

const configuracaoSchema = z.object({
  etiqueta: z.string().trim().min(1),
  dominios: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/),
    )
    .default([]),
});

export type ConfiguracaoDaCobranca = z.infer<typeof configuracaoSchema>;

/** Lê `settings.cobranca_externa`. Ausente ou torto = `null`, e `null` não envia. */
export function lerConfiguracao(settings: unknown): ConfiguracaoDaCobranca | null {
  if (!settings || typeof settings !== "object") return null;
  const lida = configuracaoSchema.safeParse((settings as Record<string, unknown>).cobranca_externa);
  return lida.success ? lida.data : null;
}

const COM_ESQUEMA = /[a-z][a-z0-9+.-]*:\/\/\S+/giu;
// Domínio solto: o WhatsApp o transforma em link mesmo sem `https://`. Letras de
// qualquer alfabeto, para o sósia com caractere de outro alfabeto também cair.
const DOMINIO_SOLTO = /(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/gu;
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/u;

function dominioPermitido(host: string, dominios: readonly string[]): boolean {
  return dominios.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * O texto só leva links de domínio permitido? Erra para o lado de recusar: um
 * "Sr.Silva" sem espaço também parece endereço, e a resposta diz o que corrigir.
 */
export function linksPermitidos(texto: string, dominios: readonly string[]): boolean {
  let resto = texto;
  for (const [bruto] of texto.matchAll(COM_ESQUEMA)) {
    let url: URL;
    try {
      url = new URL(bruto);
    } catch {
      return false;
    }
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
    if (!dominioPermitido(url.hostname.toLowerCase(), dominios)) return false;
    resto = resto.replace(bruto, " ");
  }
  if (IPV4.test(resto)) return false;
  for (const [achado] of resto.matchAll(DOMINIO_SOLTO)) {
    if (!dominioPermitido(achado.toLowerCase(), dominios)) return false;
  }
  return true;
}

// Nome de domínio com letra no fim: exclui IPv4 (`10.1.1.4`) e IPv6 (`[::1]`) como host.
const HOST_DE_DOMINIO = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/;

/**
 * O endereço do PDF, pronto para o gateway baixar, ou `null` quando não pode ir.
 *
 * Só `https`, sem usuário nem senha, sem porta, sem fragmento (`#`) e com host
 * que é NOME de domínio da lista da organização (ou subdomínio dele). A query fica,
 * porque é nela que mora a assinatura do site. O resultado é o endereço NORMALIZADO
 * (`URL.href`): quem confere e quem baixa leem os mesmos bytes, sem diferença de
 * interpretação entre dois leitores de URL.
 *
 * Isto NÃO substitui a guarda anti-SSRF do envio (`assertUrlDeMidiaSegura`, que
 * resolve o DNS e recusa rede interna): as duas valem.
 */
export function enderecoDoDocumento(bruta: string, dominios: readonly string[]): string | null {
  let url: URL;
  try {
    url = new URL(bruta);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.port !== "") return null;
  if (url.hash !== "") return null;
  const host = url.hostname.toLowerCase();
  if (!HOST_DE_DOMINIO.test(host) || !dominioPermitido(host, dominios)) return null;
  return url.href;
}

/**
 * O corpo como o recibo da `Idempotency-Key` o compara. O endereço do PDF perde a
 * query (a assinatura): ela muda a cada tentativa do site, e uma repetição do mesmo
 * pedido com assinatura nova não pode virar `409 idempotency_conflict`. Origem,
 * caminho e nome do arquivo seguem na comparação. Sem `document`, o corpo sai igual
 * ao que entrou, e o recibo de quem só manda texto não muda.
 */
export function corpoDoRecibo(corpo: CorpoDaCobranca): CorpoDaCobranca {
  if (!corpo.document) return corpo;
  try {
    const url = new URL(corpo.document.url);
    return { ...corpo, document: { ...corpo.document, url: `${url.origin}${url.pathname}` } };
  } catch {
    return corpo;
  }
}
