/**
 * Proposta comercial enviada por um site de fora, por chave restrita: as regras puras.
 *
 * É a irmã da cobrança externa (`lib/cobranca-externa/regras.ts`) e herda dela o que
 * não muda: o corpo (`phone_number`, `body`, `document?`), a conferência de link e de
 * endereço do PDF e o recibo da `Idempotency-Key`. O que é DELA, e por isso não pode
 * ser atendido pela chave da cobrança nem a substituir:
 *
 * - o escopo `proposta_externa:enviar`, que não abre nada além de
 *   `POST /api/v1/proposta-externa/enviar`;
 * - o teto de 5 mensagens por chave em 24 horas (proposta é uma por vez, com uma pessoa
 *   clicando; a cobrança passa de 20);
 * - as marcas na mensagem, que separam a contagem do teto: proposta não gasta o teto da
 *   cobrança e vice-versa;
 * - a configuração `organizations.settings.proposta_externa` (etiqueta e domínios), que
 *   tem a MESMA forma da da cobrança, mas é outra chave: aprovar um contato para
 *   cobrança não o aprova para proposta.
 */
import { lerConfiguracao, type ConfiguracaoDaCobranca } from "@/lib/cobranca-externa/regras";

export {
  TAMANHO_MAXIMO_DO_TEXTO,
  TIPO_DO_DOCUMENTO,
  corpoDaCobrancaSchema as corpoDaPropostaSchema,
  corpoDoRecibo,
  enderecoDoDocumento,
  linksPermitidos,
} from "@/lib/cobranca-externa/regras";

/** Escopo da chave restrita. Nunca é atendido por `mcp:*` nem por `cobranca_externa:enviar`. */
export const ESCOPO_PROPOSTA_EXTERNA = "proposta_externa:enviar";

/** Mensagens por chave em 24 horas. */
export const TETO_DIARIO_POR_CHAVE = 5;

/** Chave em `messages.metadata` que conta o teto e diz de onde a mensagem veio. */
export const MARCA_DA_CHAVE_NA_MENSAGEM = "proposta_externa_token_id";

/** A `Idempotency-Key` do pedido, gravada na mensagem: a segunda trava contra mandar a proposta duas vezes. */
export const MARCA_DO_PEDIDO_NA_MENSAGEM = "proposta_externa_pedido";

/** Lê `settings.proposta_externa`. Ausente ou torto = `null`, e `null` não envia. */
export function lerConfiguracaoDaProposta(settings: unknown): ConfiguracaoDaCobranca | null {
  if (!settings || typeof settings !== "object") return null;
  // A forma é a mesma da cobrança: reaproveita o leitor, trocando só a chave de onde ele lê.
  return lerConfiguracao({
    cobranca_externa: (settings as Record<string, unknown>).proposta_externa,
  });
}
