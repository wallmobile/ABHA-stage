import { PdfDocument, PdfFlow } from '../common/pdf';

export const ROUTE_LABELS: Record<string, string> = {
  ORAL: 'By mouth', SUBLINGUAL: 'Under the tongue', TOPICAL: 'On the skin', INHALATION: 'Inhaled', NASAL: 'In the nose',
  OPHTHALMIC: 'In the eye', OTIC: 'In the ear', RECTAL: 'Rectal', VAGINAL: 'Vaginal', TRANSDERMAL: 'Skin patch',
  INTRAVENOUS: 'Intravenous', INTRAMUSCULAR: 'Intramuscular', SUBCUTANEOUS: 'Subcutaneous', OTHER: 'Other',
};
export const TIMING_LABELS: Record<string, string> = {
  BEFORE_FOOD: 'Before food', AFTER_FOOD: 'After food', WITH_FOOD: 'With food', EMPTY_STOMACH: 'Empty stomach',
  BEDTIME: 'At bedtime', AS_NEEDED: 'When needed',
};

export interface PrescriptionPdfInput {
  facility: { name: string; address: string | null; timezone: string };
  hospitalName: string;
  doctor: { fullName: string; qualification?: string | null; registrationNumber?: string | null; registrationCouncil?: string | null; specialty?: string | null };
  patient: { fullName: string; uhid: string; gender: string; dateOfBirth: Date; dobEstimated: boolean; phone?: string | null };
  rx: {
    id: string; version: number; status: string; issuedAt: Date; advice: string | null; amendmentReason: string | null;
    cancelReason: string | null; replaced: boolean;
  };
  items: { medicineName: string; dose: string; frequency: string; durationDays: number; quantity: number; instructions: string | null; route: string | null; timing: string | null }[];
  diagnoses: string[];
  allergies: string[];
  followUp: { date: Date | null; instructions: string | null };
}

const date = (d: Date, timeZone: string, withTime = false) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone, day: '2-digit', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: true } : {}),
  }).format(d);

/** Completed years on `at`; dates of birth are stored as calendar dates (UTC midnight). */
export function ageOn(dob: Date, at: Date, timeZone: string): number {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at).split('-').map(Number);
  let age = y - dob.getUTCFullYear();
  if (m < dob.getUTCMonth() + 1 || (m === dob.getUTCMonth() + 1 && d < dob.getUTCDate())) age--;
  return Math.max(age, 0);
}

const GENDER: Record<string, string> = { MALE: 'Male', FEMALE: 'Female', OTHER: 'Other', UNKNOWN: 'Not stated' };

/** The printable prescription. Only issued prescriptions are rendered; a cancelled or replaced one is marked so across every page. */
export function renderPrescriptionPdf(p: PrescriptionPdfInput): Buffer {
  const tz = p.facility.timezone;
  const doc = new PdfDocument(`Prescription ${p.patient.uhid} v${p.rx.version}`);
  const mark = p.rx.status === 'CANCELLED' ? (p.rx.replaced ? 'REPLACED' : 'CANCELLED') : null;
  const footer = () => {
    doc.text(48, 806, `Prescription ${p.rx.id.slice(0, 8)} - version ${p.rx.version} - ${p.patient.uhid}`, { size: 7.5, gray: 0.45 });
    if (mark) doc.watermark(`${mark} - NOT VALID`);
  };
  const flow = new PdfFlow(doc, () => footer());
  footer();
  const { left, right } = flow;

  // Hospital and facility.
  flow.paragraph(p.hospitalName, { size: 15, bold: true, width: 330 });
  flow.paragraph(p.facility.name + (p.facility.address ? `, ${p.facility.address}` : ''), { size: 9, gray: 0.35, width: 330 });
  doc.textRight(right, 48, 'PRESCRIPTION', { size: 12, bold: true });
  doc.textRight(right, 64, date(p.rx.issuedAt, tz, true), { size: 9 });
  doc.textRight(right, 77, p.rx.version > 1 ? `Revised (version ${p.rx.version})` : 'Original', { size: 9, gray: 0.35 });
  // Below both the hospital name and the date block on the right.
  flow.gap(Math.max(0, 92 - flow.top) + 6);
  flow.rule(0.2, 1);
  flow.gap(8);

  // Doctor and patient side by side.
  const top = flow.top;
  const d = p.doctor;
  const doctorLines = [
    d.qualification ?? null,
    d.specialty ?? null,
    d.registrationNumber ? `Reg. No. ${d.registrationNumber}${d.registrationCouncil ? `, ${d.registrationCouncil}` : ''}` : 'Registration details not recorded',
  ].filter((x): x is string => !!x);
  doc.text(left, top, d.fullName, { size: 10.5, bold: true });
  doctorLines.forEach((l, i) => doc.text(left, top + 15 + i * 12, l, { size: 9, gray: d.registrationNumber || i < doctorLines.length - 1 ? 0 : 0.45 }));
  const px = 320;
  const age = ageOn(p.patient.dateOfBirth, p.rx.issuedAt, tz);
  doc.text(px, top, p.patient.fullName, { size: 10.5, bold: true });
  doc.text(px, top + 15, `${p.patient.dobEstimated ? 'About ' : ''}${age} years, ${GENDER[p.patient.gender] ?? p.patient.gender}`, { size: 9 });
  doc.text(px, top + 27, `UHID ${p.patient.uhid}`, { size: 9 });
  flow.gap(Math.max(15 + doctorLines.length * 12, 39) + 8);
  flow.rule();
  flow.gap(8);

  flow.paragraph(`Known allergies: ${p.allergies.length ? p.allergies.join(', ') : 'None recorded'}`, { size: 9.5, bold: p.allergies.length > 0 });
  if (p.diagnoses.length) flow.paragraph(`Diagnosis: ${p.diagnoses.join('; ')}`, { size: 9.5 });
  flow.gap(8);

  // Medicines.
  flow.paragraph('Rx', { size: 14, bold: true });
  flow.gap(2);
  const cols = [
    { x: left, width: 16 }, { x: left + 18, width: 170 }, { x: left + 192, width: 70 }, { x: left + 266, width: 92 },
    { x: left + 362, width: 62 }, { x: left + 428, width: 42 }, { x: left + 472, width: right - left - 472 },
  ];
  flow.row(['#', 'Medicine', 'Dose', 'How / when', 'Frequency', 'Days', 'Qty'].map((text, i) => ({ ...cols[i], text, bold: true })), 8.5);
  flow.gap(2);
  flow.rule(0.75);
  flow.gap(5);
  p.items.forEach((it, n) => {
    const how = [it.route ? ROUTE_LABELS[it.route] : null, it.timing ? TIMING_LABELS[it.timing] : null].filter(Boolean).join(', ') || '-';
    flow.row([
      { ...cols[0], text: `${n + 1}.` },
      { ...cols[1], text: it.medicineName, bold: true },
      { ...cols[2], text: it.dose },
      { ...cols[3], text: how },
      { ...cols[4], text: it.frequency },
      { ...cols[5], text: String(it.durationDays) },
      { ...cols[6], text: String(it.quantity) },
    ]);
    if (it.instructions) flow.paragraph(it.instructions, { x: cols[1].x, width: right - cols[1].x, size: 8.5, gray: 0.3 });
    flow.gap(5);
  });
  flow.rule();
  flow.gap(10);

  if (p.rx.advice) {
    flow.paragraph('Advice', { size: 10, bold: true });
    flow.paragraph(p.rx.advice, { size: 9.5 });
    flow.gap(8);
  }
  if (p.followUp.date || p.followUp.instructions) {
    flow.paragraph('Follow-up', { size: 10, bold: true });
    if (p.followUp.date) flow.paragraph(`Review on ${date(p.followUp.date, 'UTC')}`, { size: 9.5 });
    if (p.followUp.instructions) flow.paragraph(p.followUp.instructions, { size: 9.5 });
    flow.gap(8);
  }
  if (p.rx.version > 1 && p.rx.amendmentReason) {
    flow.paragraph(`This revision replaces version ${p.rx.version - 1}. Reason: ${p.rx.amendmentReason}`, { size: 8.5, gray: 0.35 });
    flow.gap(6);
  }
  if (mark) {
    flow.paragraph(
      p.rx.replaced ? 'This version was replaced by a later revision and must not be dispensed.' : `Cancelled: ${p.rx.cancelReason ?? 'no reason given'}. Must not be dispensed.`,
      { size: 9.5, bold: true },
    );
    flow.gap(6);
  }

  // Signature.
  flow.ensure(60);
  flow.gap(34);
  doc.rule(right - 170, flow.top, right, 0.5, 0.3);
  flow.gap(4);
  doc.textRight(right, flow.top, d.fullName, { size: 9, bold: true });
  doc.textRight(right, flow.top + 12, 'Signature', { size: 8, gray: 0.45 });
  return doc.toBuffer();
}
