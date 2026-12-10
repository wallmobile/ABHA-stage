/**
 * A small, dependency-free PDF writer for printable documents (A4, Helvetica, text and rules only).
 *
 * Uses the 14 standard PDF fonts, so nothing is embedded. They cover Latin text only: characters outside
 * printable ASCII are reduced to their base letter where possible ("é" -> "e") and otherwise shown as "?".
 * Content streams are left uncompressed; documents are a few kilobytes.
 */

// Advance widths (1/1000 em) of printable ASCII 32..126, from the Adobe Helvetica AFM files.
const REGULAR = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
  556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611,
  611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

export const PAGE = { width: 595.28, height: 841.89 } as const;

/** Reduces text to what the standard fonts can show. */
export function pdfSafe(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/₹/g, 'Rs.')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7e]/g, '?');
}

export function textWidth(text: string, size: number, bold = false): number {
  const table = bold ? BOLD : REGULAR;
  let w = 0;
  for (const ch of pdfSafe(text)) w += table[ch.charCodeAt(0) - 32];
  return (w * size) / 1000;
}

/** Breaks text into lines no wider than `width`; a word longer than a line is split. */
export function wrap(text: string, width: number, size: number, bold = false): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const word of pdfSafe(para).split(' ').filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= width) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      let rest = word;
      while (textWidth(rest, size, bold) > width) {
        let n = rest.length - 1;
        while (n > 1 && textWidth(rest.slice(0, n), size, bold) > width) n--;
        lines.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

const escape = (s: string) => pdfSafe(s).replace(/[\\()]/g, (c) => `\\${c}`);
const num = (n: number) => (Math.round(n * 100) / 100).toString();

export interface TextOptions { size?: number; bold?: boolean; gray?: number }

/** Builds a document page by page. Coordinates are in points from the top-left corner. */
export class PdfDocument {
  private pages: string[][] = [];
  private current: string[] = [];

  constructor(private readonly title: string) {
    this.addPage();
  }

  addPage() {
    this.current = [];
    this.pages.push(this.current);
  }

  get pageCount() {
    return this.pages.length;
  }

  text(x: number, top: number, text: string, o: TextOptions = {}) {
    const size = o.size ?? 10;
    const gray = o.gray ?? 0;
    this.current.push(
      `BT /${o.bold ? 'F2' : 'F1'} ${size} Tf ${num(gray)} g ${num(x)} ${num(PAGE.height - top - size)} Td (${escape(text)}) Tj ET`,
    );
  }

  /** Right-aligned text ending at `right`. */
  textRight(right: number, top: number, text: string, o: TextOptions = {}) {
    this.text(right - textWidth(text, o.size ?? 10, o.bold), top, text, o);
  }

  rule(x1: number, top: number, x2: number, width = 0.5, gray = 0.6) {
    const y = num(PAGE.height - top);
    this.current.push(`${num(gray)} G ${num(width)} w ${num(x1)} ${y} m ${num(x2)} ${y} l S`);
  }

  /** Large, light diagonal text across the page (e.g. "CANCELLED"). */
  watermark(text: string) {
    const c = Math.SQRT1_2;
    // As large as fits along the diagonal with a margin, at most 72 pt.
    const size = Math.min(72, (PAGE.width * 0.8) / c / textWidth(text, 1, true));
    const w = textWidth(text, size, true);
    const x = PAGE.width / 2 - (w / 2) * c;
    const y = PAGE.height / 2 - (w / 2) * c;
    this.current.unshift(`BT /F2 ${num(size)} Tf 0.85 g ${num(c)} ${num(c)} ${num(-c)} ${num(c)} ${num(x)} ${num(y)} Tm (${escape(text)}) Tj ET`);
  }

  toBuffer(): Buffer {
    const objects: string[] = [];
    const add = (body: string) => objects.push(body) && objects.length;
    const catalog = add('');
    const pagesId = add('');
    const regular = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const info = add(`<< /Title (${escape(this.title)}) /Producer (HMS) >>`);
    const kids: number[] = [];
    for (const ops of this.pages) {
      const stream = ops.join('\n');
      const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      kids.push(
        add(
          `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] ` +
            `/Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`,
        ),
      );
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

    let out = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}

/** A top-down writer that starts a new page when the next block would not fit. */
export class PdfFlow {
  readonly left = 48;
  readonly right = PAGE.width - 48;
  private y = 48;
  private readonly bottom = PAGE.height - 60;

  constructor(readonly doc: PdfDocument, private readonly onNewPage: (flow: PdfFlow) => void = () => {}) {}

  get top() {
    return this.y;
  }

  ensure(height: number) {
    if (this.y + height <= this.bottom) return;
    this.doc.addPage();
    this.y = 48;
    this.onNewPage(this);
  }

  gap(h: number) {
    this.y += h;
  }

  /** Wrapped paragraph; returns the height used. */
  paragraph(text: string, o: TextOptions & { x?: number; width?: number } = {}) {
    const size = o.size ?? 10;
    const x = o.x ?? this.left;
    const lines = wrap(text, o.width ?? this.right - x, size, o.bold);
    const lead = size * 1.35;
    for (const line of lines) {
      this.ensure(lead);
      this.doc.text(x, this.y, line, o);
      this.y += lead;
    }
  }

  /** Several wrapped columns on one row, kept together on a page. */
  row(cells: { x: number; width: number; text: string; bold?: boolean }[], size = 9.5) {
    const wrapped = cells.map((c) => wrap(c.text, c.width, size, c.bold));
    const lead = size * 1.35;
    const height = Math.max(...wrapped.map((w) => w.length)) * lead;
    this.ensure(height);
    wrapped.forEach((lines, i) => lines.forEach((l, j) => this.doc.text(cells[i].x, this.y + j * lead, l, { size, bold: cells[i].bold })));
    this.y += height;
  }

  rule(gray = 0.6, width = 0.5) {
    this.doc.rule(this.left, this.y, this.right, width, gray);
  }
}
