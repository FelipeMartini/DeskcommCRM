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

export const corpoDaCobrancaSchema = z
  .object({
    phone_number: z.string().trim().min(8).max(32),
    body: z.string().trim().min(1).max(TAMANHO_MAXIMO_DO_TEXTO),
  })
  .strict();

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
  const lida = configuracaoSchema.safeParse(
    (settings as Record<string, unknown>).cobranca_externa,
  );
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
