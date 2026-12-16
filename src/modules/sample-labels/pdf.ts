import PDFDocument from 'pdfkit';
import {
  placeLabels,
  validateBatch,
  type LabelItem,
  type PlacementLayout,
} from './batch.js';

export interface LabelAssets {
  font: Buffer;
  logo: Buffer;
  /** Unicode cmap of the supplied font. Required to avoid silently printing missing glyphs. */
  supportedCodePoints: readonly number[];
}
export interface LabelIssue {
  index: number;
  reason: 'overflow' | 'unsupported-characters';
  message: string;
}

// Avery 5163, in PDF points: US Letter, 1/2-inch top, 5/32-inch left,
// two 4-inch columns separated by 3/16 inch, five 2-inch rows.
export const AVERY_5163 = Object.freeze({
  pageWidth: 612,
  pageHeight: 792,
  width: 288,
  height: 144,
  left: 11.25,
  top: 36,
  columnPitch: 301.5,
  rowPitch: 144,
});
const TEXT_WIDTH = 260;
// Calibrated against the user's Avery print PDF. Baselines are relative to a
// label's top edge; using alphabetic baselines avoids font ascent differences.
const INGREDIENT_BASELINE = 92.4231;
const SAMPLE_BASELINE = 109.2231;
const INGREDIENT_HEIGHT = 36;

function documentFor(assets: LabelAssets): PDFKit.PDFDocument {
  // PDFKit supports Buffer fonts in the constructor; upstream @types still says string.
  return new PDFDocument({
    autoFirstPage: false,
    font: assets.font as unknown as string,
    margin: 0,
    size: 'LETTER',
    info: { Title: 'GRD Sample Labels', Author: 'Global Resources Direct' },
  });
}

function normalizedText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function ingredientOptions(
  doc: PDFKit.PDFDocument,
  size: number,
): PDFKit.Mixins.TextOptions {
  // Avery uses 1.2x line spacing (16.8pt at the normal 14pt size).
  return {
    width: TEXT_WIDTH,
    align: 'center',
    baseline: 'alphabetic',
    lineGap: size * 1.2 - doc.currentLineHeight(true),
  };
}

function fittingSize(doc: PDFKit.PDFDocument, text: string): number | null {
  for (let size = 14; size >= 10; size--) {
    doc.fontSize(size);
    // The same width, font and line spacing are used to measure and draw.
    if (
      doc.heightOfString(text, ingredientOptions(doc, size)) <=
      INGREDIENT_HEIGHT + 0.001
    )
      return size;
  }
  return null;
}

export function preflightLabels(
  batch: readonly LabelItem[],
  assets: LabelAssets,
): LabelIssue[] {
  validateBatch(batch);
  const doc = documentFor(assets);
  // PDFKit's text measurement needs a page even when there is no output.
  doc.addPage();
  const supported = new Set(assets.supportedCodePoints);
  const issues: LabelIssue[] = [];
  try {
    batch.forEach((item, index) => {
      const text = normalizedText(item.ingredient);
      if ([...text].some((char) => !supported.has(char.codePointAt(0)!))) {
        issues.push({
          index,
          reason: 'unsupported-characters',
          message:
            'The ingredient contains characters this font cannot print. Revise the label text or skip it.',
        });
      } else if (fittingSize(doc, text) === null) {
        issues.push({
          index,
          reason: 'overflow',
          message:
            'The ingredient does not fit legibly at 10pt. Revise the label text or skip it.',
        });
      }
    });
  } finally {
    doc.end();
    doc.resume();
  }
  return issues;
}

export async function generatePdf(
  batch: readonly LabelItem[],
  layout: PlacementLayout,
  assets: LabelAssets,
  sheetCount?: number,
): Promise<Buffer> {
  if (!batch.length)
    throw new Error('Cannot create a PDF from an empty batch.');
  const placements = placeLabels(batch, layout);
  if (
    sheetCount !== undefined &&
    (!Number.isInteger(sheetCount) ||
      sheetCount <= placements.at(-1)!.page ||
      sheetCount > 1000)
  )
    throw new Error('Invalid sheet count.');
  const issues = preflightLabels(batch, assets);
  if (issues.length)
    throw new Error(
      issues
        .map(
          (issue) =>
            `Sample ${batch[issue.index]!.sampleNumber}: ${issue.message}`,
        )
        .join('\n'),
    );
  const doc = documentFor(assets);
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  let currentPage = -1;
  const logo = 'data:image/jpeg;base64,' + assets.logo.toString('base64');
  for (const placement of placements) {
    while (currentPage < placement.page) {
      doc.addPage();
      currentPage++;
    }
    const x =
      AVERY_5163.left + ((placement.slot - 1) % 2) * AVERY_5163.columnPitch;
    const y =
      AVERY_5163.top +
      Math.floor((placement.slot - 1) / 2) * AVERY_5163.rowPitch;
    // Print-export placement differs from the browser editor's logo offset.
    doc.image(logo, x + 69.9168, y + 19.87789, {
      width: 148.1665,
      height: 52.2232,
    });
    const text = normalizedText(placement.item.ingredient);
    const size = fittingSize(doc, text)!;
    const options = ingredientOptions(doc, size);
    const sampleBaseline = Math.max(
      SAMPLE_BASELINE,
      INGREDIENT_BASELINE + doc.heightOfString(text, options),
    );
    doc
      .fontSize(size)
      .fillColor('#000000')
      .text(text, x + 14, y + INGREDIENT_BASELINE, options);
    doc
      .fontSize(14)
      .text(
        `GRD SAMPLE# ${placement.item.sampleNumber}`,
        x + 14,
        y + sampleBaseline,
        {
          width: TEXT_WIDTH,
          align: 'center',
          lineBreak: false,
          baseline: 'alphabetic',
        },
      );
  }
  while (sheetCount && currentPage + 1 < sheetCount) {
    doc.addPage();
    currentPage++;
  }
  doc.end();
  return result;
}
