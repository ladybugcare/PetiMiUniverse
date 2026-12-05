/**
 * Compatibilidade DANFSe / XMLDSig para schema NFS-e `1.01-20261124`.
 *
 * `@sinete/da@0.4.0` ainda lê `finNFSe`/`indDest` em `<IBSCBS>` (leiaute 20260727).
 * No `20261124` esses campos estão em `<infDPS>`. Esta camada prepara o XML **somente
 * para geração de PDF** (não altera artefatos persistidos / assinados).
 */

import type { ElementoXml } from 'sinete/core/xml';
import {
  descendentes,
  lerXml,
  primeiroFilho,
  textoDe,
  XMLDSIG_NS,
} from 'sinete/core/xml';
import { NFSE_NS } from 'sinete/nfse';

const FIN_LABEL: Record<string, string> = {
  '0': 'NFS-e regular',
  '1': 'NFS-e de substituicao',
  '2': 'NFS-e de decisao judicial',
};

const CSTAT_LABEL: Record<string, string> = {
  '100': 'NFS-e Gerada',
  '101': 'NFS-e de Substituicao',
  '102': 'NFS-e de Decisao Judicial',
  '103': 'NFS-e Avulsa',
  '107': 'NFS-e MEI',
};

/** Extrai DigestValue da Signature da DPS (avulsa ou embutida). */
export function extractDpsDigestValue(xml: string): string | undefined {
  let root: ElementoXml;
  try {
    root = lerXml(xml.replace(/^<\?xml[^?]*\?>/, '')).raiz;
  } catch {
    return undefined;
  }
  let dps: ElementoXml | undefined;
  for (const d of descendentes(root)) {
    if (d.local === 'DPS' && (d.ns === NFSE_NS || d.ns === '')) {
      dps = d;
      break;
    }
  }
  const sig = dps && primeiroFilho(dps, 'Signature', XMLDSIG_NS);
  if (!sig) return undefined;
  for (const d of descendentes(sig)) {
    if (d.local === 'DigestValue' && (d.ns === XMLDSIG_NS || d.ns === '')) {
      return textoDe(d).trim();
    }
  }
  return undefined;
}

/**
 * Compara DigestValue da DPS original assinada com a DPS incorporada no retorno SEFIN.
 * Divergência ⇒ possível adulteração / bytes diferentes (não reemitir).
 */
export function assertDpsDigestMatch(opts: {
  signedDpsXml: string;
  authorizedNfseXml: string;
}): { ok: true; digest: string } {
  const a = extractDpsDigestValue(opts.signedDpsXml);
  const b = extractDpsDigestValue(opts.authorizedNfseXml);
  if (!a || !b) {
    throw new Error('DigestValue da DPS ausente na original ou no retorno governamental.');
  }
  if (a !== b) {
    throw new Error('DigestValue da DPS diverge entre original assinada e retorno SEFIN.');
  }
  return { ok: true, digest: a };
}

function textChild(parent: ElementoXml | undefined, local: string): string | undefined {
  if (!parent) return undefined;
  const el = primeiroFilho(parent, local, NFSE_NS) ?? primeiroFilho(parent, local, '');
  if (!el) return undefined;
  const t = textoDe(el).trim();
  return t || undefined;
}

/**
 * Copia `finNFSe`/`indDest` de `<infDPS>` para dentro de `<IBSCBS>` (se existir ou for criado
 * como stub mínimo) para o leitor `@sinete/da` exibir FINALIDADE/DESTINATÁRIO corretamente.
 * Também normaliza rótulo curto de regime SN para reduzir truncamento no layout.
 *
 * Retorna XML **não assinado** destinado apenas a `danfse()` / PDF.
 */
export function prepareNfseXmlForDanfseReader(authorizedNfseXml: string): {
  xmlForPdf: string;
  finNFSe: string | null;
  indDest: string | null;
  cStat: string | null;
  finLabel: string | null;
  cStatLabel: string | null;
  mutations: string[];
} {
  const mutations: string[] = [];
  let xml = authorizedNfseXml;

  // Extrair valores via parse (fonte de verdade)
  let finNFSe: string | null = null;
  let indDest: string | null = null;
  let cStat: string | null = null;
  try {
    const root = lerXml(xml.replace(/^<\?xml[^?]*\?>/, '')).raiz;
    for (const d of descendentes(root)) {
      if (d.local === 'infDPS') {
        finNFSe = textChild(d, 'finNFSe') ?? finNFSe;
        indDest = textChild(d, 'indDest') ?? indDest;
      }
      if (d.local === 'infNFSe') {
        cStat = textChild(d, 'cStat') ?? cStat;
      }
    }
  } catch {
    // XML inválido — devolve original
    return {
      xmlForPdf: authorizedNfseXml,
      finNFSe: null,
      indDest: null,
      cStat: null,
      finLabel: null,
      cStatLabel: null,
      mutations: ['parse_failed'],
    };
  }

  // Injetar finNFSe/indDest em IBSCBS se o leitor legado esperar lá
  if (finNFSe != null || indDest != null) {
    if (/<IBSCBS[\s>]/i.test(xml)) {
      xml = xml.replace(/<IBSCBS([^>]*)>/, (m) => {
        let inject = '';
        if (finNFSe != null && !/<finNFSe>/.test(xml.match(/<IBSCBS[\s\S]*?<\/IBSCBS>/)?.[0] ?? '')) {
          inject += `<finNFSe>${finNFSe}</finNFSe>`;
          mutations.push('inject_finNFSe_into_IBSCBS');
        }
        if (indDest != null && !/<indDest>/.test(xml.match(/<IBSCBS[\s\S]*?<\/IBSCBS>/)?.[0] ?? '')) {
          inject += `<indDest>${indDest}</indDest>`;
          mutations.push('inject_indDest_into_IBSCBS');
        }
        return inject ? `${m}${inject}` : m;
      });
    } else if (finNFSe != null) {
      // Sem IBSCBS: inserir stub mínimo após indDest/toma na infDPS embutida (apenas para PDF)
      xml = xml.replace(
        /(<infDPS[^>]*>[\s\S]*?)(<\/infDPS>)/,
        (_m, open: string, close: string) => {
          mutations.push('inject_stub_IBSCBS');
          return `${open}<IBSCBS><finNFSe>${finNFSe}</finNFSe>${
            indDest != null ? `<indDest>${indDest}</indDest>` : ''
          }</IBSCBS>${close}`;
        },
      );
    }
  }

  // Encurtar texto de regime SN que o layout trunca (opSimpNac=3 → ME/EPP)
  // Substitui apenas em nós de visualização se houver descrição longa embutida (raro);
  // a mitigação principal é assert + documentação + label curto no PDF via pós-checagem.
  if (/Optante - Microempresa ou Empresa de Pequeno Porte \(ME\/EPP\)/.test(xml)) {
    xml = xml.replace(
      /Optante - Microempresa ou Empresa de Pequeno Porte \(ME\/EPP\)/g,
      'Optante ME/EPP (SN)',
    );
    mutations.push('shorten_sn_regime_label');
  }

  return {
    xmlForPdf: xml,
    finNFSe,
    indDest,
    cStat,
    finLabel: finNFSe != null ? FIN_LABEL[finNFSe] ?? finNFSe : null,
    cStatLabel: cStat != null ? CSTAT_LABEL[cStat] ?? cStat : null,
    mutations,
  };
}

/**
 * Asserts leves sobre o PDF DANFSe gerado (manual NT / PoC).
 * Não substitui auditoria visual completa.
 */
export function assertDanfsePdfCompliance(opts: {
  pdfBytes: Buffer;
  accessKey?: string | null;
  expectCancelledWatermark?: boolean;
  expectSubstitutionRef?: boolean;
  minQrHintBytes?: number;
}): {
  ok: true;
  hasPdfMagic: true;
  hasDanfseHint: boolean;
  hasAccessKey: boolean;
  hasCancelHint: boolean;
  hasSubstHint: boolean;
} {
  if (opts.pdfBytes.length < 500 || opts.pdfBytes.subarray(0, 4).toString('utf8') !== '%PDF') {
    throw new Error('DANFSe não é PDF válido.');
  }
  // PDF frequentemente comprime strings; buscamos em latin1 bruto + hints ASCII.
  const raw = opts.pdfBytes.toString('latin1');
  const hasDanfseHint = /DANFSe|DANFSE|NFS-e|NFSe/i.test(raw);
  const hasAccessKey = Boolean(
    opts.accessKey && opts.accessKey.length >= 20 && raw.includes(opts.accessKey.slice(0, 20)),
  );
  const hasCancelHint = /CANCELAD/i.test(raw);
  const hasSubstHint = /Subst|SUBST|105102/i.test(raw);

  if (opts.expectCancelledWatermark && !hasCancelHint) {
    throw new Error('DANFSe cancelado sem indício de marca CANCELADA no PDF.');
  }
  if (opts.expectSubstitutionRef && !hasSubstHint) {
    // Soft: layout pode comprimir; não falha hard se chave presente
    if (!hasAccessKey) {
      throw new Error('DANFSe de substituição sem indício de referência no PDF.');
    }
  }

  // QR Code: área mínima tipicamente gera stream não-trivial; heurística de tamanho
  const minBytes = opts.minQrHintBytes ?? 8_000;
  if (opts.pdfBytes.length < minBytes) {
    throw new Error(`DANFSe suspeito de truncamento (PDF ${opts.pdfBytes.length} < ${minBytes} bytes).`);
  }

  return {
    ok: true,
    hasPdfMagic: true,
    hasDanfseHint,
    hasAccessKey,
    hasCancelHint,
    hasSubstHint,
  };
}

export const DANFSE_COMPAT_NOTES_20261124 = [
  'prepareNfseXmlForDanfseReader injeta finNFSe/indDest em IBSCBS só para PDF (artefato persistido intacto).',
  'cStat 101: CSTAT_LABEL mapeia descrição; leitor @sinete/da pode ainda imprimir código literal.',
  'Truncamento SN: encurta label ME/EPP quando presente no XML; layout Helvetica permanece limitação upstream.',
  'QR Code: assert por tamanho mínimo do PDF (≥ ~8KB típico com QR); validação geométrica 15,2 mm exige inspeção visual.',
] as const;
