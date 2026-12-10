import { PAGE, PdfDocument, PdfFlow, pdfSafe, textWidth, wrap } from './pdf';
import { ageOn, renderPrescriptionPdf, type PrescriptionPdfInput } from '../emr/prescription-pdf';

/** Checks the cross-reference table: every entry must point at the start of its object. */
function checkStructure(pdf: Buffer) {
  const s = pdf.toString('latin1');
  expect(s.startsWith('%PDF-1.4\n')).toBe(true);
  expect(s.trimEnd().endsWith('%%EOF')).toBe(true);
  const startxref = Number(s.match(/startxref\n(\d+)\n%%EOF/)![1]);
  expect(s.slice(startxref, startxref + 4)).toBe('xref');
  const [, count] = s.slice(startxref).match(/xref\n0 (\d+)\n/)!.map(Number);
  const entries = s.slice(startxref).split('\n').slice(3, 2 + count);
  entries.forEach((e, i) => expect(s.slice(Number(e.slice(0, 10)), Number(e.slice(0, 10)) + 12)).toMatch(new RegExp(`^${i + 1} 0 obj`)));
  // Stream lengths must match their content.
  for (const m of s.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
    const start = m.index! + m[0].length;
    expect(s.slice(start + Number(m[1]), start + Number(m[1]) + 10)).toBe('\nendstream');
  }
  return s;
}

describe('pdf writer', () => {
  it('reduces text to what the standard fonts can show', () => {
    expect(pdfSafe('José’s “dose” – ₹50\nnext')).toBe('Jose\'s "dose" - Rs.50 next');
    expect(pdfSafe('राम')).toBe('???');
  });

  it('measures and wraps with Helvetica widths', () => {
    expect(textWidth('Hello', 10)).toBeCloseTo(22.78, 2);
    expect(textWidth('Hello', 10, true)).toBeGreaterThan(textWidth('Hello', 10));
    const lines = wrap('The quick brown fox jumps over the lazy dog', 80, 10);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(textWidth(l, 10)).toBeLessThanOrEqual(80);
    expect(wrap('x'.repeat(200), 50, 10).every((l) => textWidth(l, 10) <= 50)).toBe(true);
  });

  it('keeps a long watermark inside the page', () => {
    const doc = new PdfDocument('W');
    doc.watermark('REPLACED - NOT VALID');
    const m = doc.toBuffer().toString('latin1').match(/BT \/F2 ([\d.]+) Tf 0.85 g [\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+ ([\d.-]+) ([\d.-]+) Tm \((.+?)\) Tj/)!;
    const [size, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const extent = textWidth(m[4], size, true) * Math.SQRT1_2;
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(x + extent).toBeLessThanOrEqual(PAGE.width);
    expect(y + extent).toBeLessThanOrEqual(PAGE.height);
  });

  it('writes a valid file with escaped text and page breaks', () => {
    const doc = new PdfDocument('Test (1)');
    const flow = new PdfFlow(doc);
    for (let i = 0; i < 120; i++) flow.paragraph(`Line ${i} with (brackets) and a back\\slash`);
    expect(doc.pageCount).toBeGreaterThan(1);
    const s = checkStructure(doc.toBuffer());
    expect(s).toContain('(Line 0 with \\(brackets\\) and a back\\\\slash) Tj');
    expect(s).toContain(`/Count ${doc.pageCount}`);
  });
});

describe('prescription pdf', () => {
  const base: PrescriptionPdfInput = {
    hospitalName: 'Demo Hospital',
    facility: { name: 'Main Campus', address: 'MG Road, Bengaluru', timezone: 'Asia/Kolkata' },
    doctor: { fullName: 'Dr. Asha Rao', qualification: 'MBBS, MD', registrationNumber: 'KMC-1234', registrationCouncil: 'Karnataka Medical Council', specialty: null },
    patient: { fullName: 'Ravi Kumar', uhid: 'UH0000001', gender: 'MALE', dateOfBirth: new Date('1990-05-16T00:00:00Z'), dobEstimated: false },
    rx: { id: '7b5f8a52-0000-4000-8000-000000000000', version: 1, status: 'ACTIVE', issuedAt: new Date('2030-05-15T03:30:00Z'), advice: 'Drink plenty of fluids', amendmentReason: null, cancelReason: null, replaced: false },
    items: [{ medicineName: 'Paracetamol 500 mg', dose: '1 tablet', frequency: 'TID', durationDays: 3, quantity: 9, instructions: 'If fever above 100 F', route: 'ORAL', timing: 'AFTER_FOOD' }],
    diagnoses: ['Viral fever'],
    allergies: ['Penicillin (Hives)'],
    followUp: { date: new Date('2030-05-20T00:00:00Z'), instructions: null },
  };

  it('counts age in the facility time zone', () => {
    // 15 May 2030, 09:00 IST: the birthday on 16 May has not come yet.
    expect(ageOn(new Date('1990-05-16T00:00:00Z'), new Date('2030-05-15T03:30:00Z'), 'Asia/Kolkata')).toBe(39);
    // 15 May 2030, 23:30 UTC is already 16 May in India.
    expect(ageOn(new Date('1990-05-16T00:00:00Z'), new Date('2030-05-15T23:30:00Z'), 'Asia/Kolkata')).toBe(40);
  });

  it('carries the doctor, patient, safety information and medicines', () => {
    const s = checkStructure(renderPrescriptionPdf(base));
    for (const text of [
      '(Demo Hospital)', '(Dr. Asha Rao)', '(Reg. No. KMC-1234, Karnataka Medical Council)', '(Ravi Kumar)', '(39 years, Male)', '(UHID UH0000001)',
      '(Known allergies: Penicillin \\(Hives\\))', '(Diagnosis: Viral fever)', '(Paracetamol 500 mg)', '(By mouth, After food)', '(TID)',
      '(If fever above 100 F)', '(Drink plenty of fluids)', '(Review on 20 May 2030)', '(15 May 2030, 09:00 am)', '(Original)',
    ]) expect(s).toContain(text);
    expect(s).not.toContain('NOT VALID');
  });

  it('says when registration details are missing, and marks revisions and replaced versions', () => {
    const missing = renderPrescriptionPdf({ ...base, doctor: { fullName: 'Dr. New' } }).toString('latin1');
    expect(missing).toContain('(Registration details not recorded)');
    const revised = renderPrescriptionPdf({ ...base, rx: { ...base.rx, version: 2, amendmentReason: 'Dose reduced' } }).toString('latin1');
    expect(revised).toContain('(Revised \\(version 2\\))');
    expect(revised).toContain('(This revision replaces version 1. Reason: Dose reduced)');
    const replaced = renderPrescriptionPdf({ ...base, rx: { ...base.rx, status: 'CANCELLED', replaced: true } }).toString('latin1');
    expect(replaced).toContain('(REPLACED - NOT VALID)');
  });

  it('runs to more pages with every page marked', () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ ...base.items[0], medicineName: `Medicine ${i}`, instructions: 'Take exactly as directed. '.repeat(8) }));
    const pdf = renderPrescriptionPdf({ ...base, items, rx: { ...base.rx, status: 'CANCELLED', cancelReason: 'Wrong patient' } });
    const s = checkStructure(pdf);
    const pages = Number(s.match(/\/Count (\d+)/)![1]);
    expect(pages).toBeGreaterThan(1);
    expect(s.match(/\(CANCELLED - NOT VALID\) Tj/g)).toHaveLength(pages);
    expect(s).toContain('(Medicine 19)');
  });
});
