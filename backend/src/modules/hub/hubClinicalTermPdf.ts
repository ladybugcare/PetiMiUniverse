import type { Response } from 'express';
import PDFDocument from 'pdfkit';
import type { ClinicalTermSnapshot } from './clinicalTermValidation';
import {
  formatAgeFromBirthDate,
  formatGuardianAddress,
  formatTaxIdDisplay,
} from './prescriptionValidation';
import {
  CLINICAL_PDF,
  drawCenteredDocumentTitle,
  drawClinicHeaderRight,
  drawClinicalStampBlock,
} from './hubClinicalValidatablePdf';

/** Bloco compacto de pet/tutor — menos altura que drawPartyIdentification (exames/RX). */
function drawCompactPartyIdentification(
  doc: InstanceType<typeof PDFDocument>,
  snapshot: ClinicalTermSnapshot,
  margin: number,
  pageW: number,
  y: number,
): number {
  const issuedLabel = new Date(snapshot.issued_at).toLocaleDateString('pt-BR');

  doc
    .font('Helvetica-Bold')
    .fontSize(9)
    .fillColor(CLINICAL_PDF.textDark)
    .text('Identificação', margin, y, { width: pageW * 0.5, continued: false });
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(CLINICAL_PDF.textMuted)
    .text(`Emitida: ${issuedLabel}`, margin, y, { width: pageW, align: 'right' });
  y = Math.max(doc.y, y + 12) + 4;

  const petBits = [
    snapshot.pet?.name || '—',
    snapshot.pet?.species || null,
    snapshot.pet?.breed || null,
    formatAgeFromBirthDate(snapshot.pet?.birth_date),
  ].filter((v) => v && v !== 'Não informado');
  const petLine = `Pet: ${petBits.join(' · ')}`;

  const guardian = snapshot.guardian;
  const docsBits = [
    guardian?.tax_id ? `CPF ${formatTaxIdDisplay(guardian.tax_id)}` : null,
    guardian?.id_doc_number?.trim() ? `RG ${guardian.id_doc_number.trim()}` : null,
  ].filter(Boolean);
  const guardianLine = `Responsável: ${guardian?.full_name || '—'}${
    docsBits.length ? ` · ${docsBits.join(' · ')}` : ''
  }`;

  const addressRaw = guardian ? formatGuardianAddress(guardian) : '';
  const address =
    addressRaw && addressRaw !== 'Não informado' ? addressRaw.trim() : '';
  const phone = (guardian?.phone || '').trim();

  doc.font('Helvetica').fontSize(9).fillColor(CLINICAL_PDF.textDark).text(petLine, margin, y, {
    width: pageW,
  });
  y = doc.y + 2;
  doc.font('Helvetica').fontSize(9).fillColor(CLINICAL_PDF.textDark).text(guardianLine, margin, y, {
    width: pageW,
  });
  y = doc.y + 2;
  if (address) {
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(CLINICAL_PDF.textMuted)
      .text(`Endereço: ${address}`, margin, y, { width: pageW });
    y = doc.y + 2;
  }
  if (phone) {
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(CLINICAL_PDF.textMuted)
      .text(`Telefone: ${phone}`, margin, y, { width: pageW });
    y = doc.y + 2;
  }

  y += 6;
  doc
    .moveTo(margin, y)
    .lineTo(doc.page.width - margin, y)
    .strokeColor(CLINICAL_PDF.border)
    .lineWidth(0.5)
    .stroke();
  return y + 10;
}

function drawWrappedBody(
  doc: InstanceType<typeof PDFDocument>,
  body: string,
  margin: number,
  pageW: number,
  y: number,
): number {
  doc.font('Helvetica-Bold').fontSize(11).fillColor(CLINICAL_PDF.textDark).text('Termo', margin, y);
  y = doc.y + 8;

  // Linha a linha para respeitar múltiplos Enters (espaçamento do modelo).
  const lines = (body || '').replace(/\r\n/g, '\n').split('\n');
  const blankLineH = 12;

  for (const line of lines) {
    if (y > doc.page.height - 120) {
      doc.addPage();
      y = margin;
    }
    if (!line.trim()) {
      y += blankLineH;
      continue;
    }
    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor(CLINICAL_PDF.textDark)
      .text(line, margin, y, {
        width: pageW,
        align: 'justify',
        lineGap: 2,
      });
    y = doc.y + 3;
  }

  return y;
}

function drawIssuedPlaceAndDate(
  doc: InstanceType<typeof PDFDocument>,
  snapshot: ClinicalTermSnapshot,
  margin: number,
  pageW: number,
  y: number,
): number {
  if (y > doc.page.height - 200) {
    doc.addPage();
    y = margin;
  } else {
    y += 8;
  }

  const dateLabel = new Date(snapshot.issued_at).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
  const place = snapshot.issued_place?.trim();
  const line = place ? `${place}, ${dateLabel}.` : `${dateLabel}.`;

  doc
    .font('Helvetica')
    .fontSize(10)
    .fillColor(CLINICAL_PDF.textDark)
    .text(line, margin, y, { width: pageW, align: 'right' });
  return doc.y + 8;
}

function drawGuardianSignatureLine(
  doc: InstanceType<typeof PDFDocument>,
  margin: number,
  pageW: number,
  y: number,
): number {
  // Espaço em branco acima da linha para a assinatura manuscrita do responsável.
  const signGapAbove = 72;
  const labelBelow = 22;
  const blockBottom = signGapAbove + labelBelow + 16;

  if (y > doc.page.height - margin - blockBottom) {
    doc.addPage();
    y = margin + 24;
  } else {
    y += signGapAbove;
  }

  const lineW = Math.min(300, pageW * 0.6);
  const x = margin + (pageW - lineW) / 2;
  doc
    .moveTo(x, y)
    .lineTo(x + lineW, y)
    .strokeColor(CLINICAL_PDF.border)
    .lineWidth(1)
    .stroke();
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(CLINICAL_PDF.textMuted)
    .text('Assinatura do(a) responsável', x, y + 8, { width: lineW, align: 'center' });
  return y + labelBelow;
}

export async function streamValidatableClinicalTermPdf(
  res: Response,
  snapshot: ClinicalTermSnapshot,
  opts?: { filename?: string },
): Promise<void> {
  const doc = new PDFDocument({ size: 'A4', margin: CLINICAL_PDF.margin, bufferPages: true });
  const safeTitle = (snapshot.title || 'termo')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .toLowerCase() || 'termo';
  const filename = opts?.filename ?? `termo-${safeTitle}.pdf`;

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  doc.pipe(res);

  const margin = CLINICAL_PDF.margin;
  const pageW = doc.page.width - margin * 2;

  let y = await drawClinicHeaderRight(doc, {
    margin,
    pageW,
    clinic: snapshot.clinic,
    veterinarian: snapshot.veterinarian,
  });
  y = drawCenteredDocumentTitle(doc, snapshot.title || 'Termo clínico', margin, pageW, y);
  y = drawCompactPartyIdentification(doc, snapshot, margin, pageW, y);
  y = drawWrappedBody(doc, snapshot.body_text || '', margin, pageW, y);
  y = drawIssuedPlaceAndDate(doc, snapshot, margin, pageW, y);
  y = await drawClinicalStampBlock(doc, snapshot.veterinarian, { margin, pageW, y });
  drawGuardianSignatureLine(doc, margin, pageW, y);

  doc.end();
}
