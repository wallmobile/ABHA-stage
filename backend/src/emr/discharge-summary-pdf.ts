import { PdfDocument, PdfFlow, wrap } from '../common/pdf';
import { ROUTE_LABELS, TIMING_LABELS, ageOn } from './prescription-pdf';

export const DISPOSITION_LABELS: Record<string, string> = {
  ROUTINE: 'Discharged home', REFERRED: 'Referred to another facility', AGAINST_MEDICAL_ADVICE: 'Left against medical advice', DECEASED: 'Deceased',
};
export const CONDITION_LABELS: Record<string, string> = { RECOVERED: 'Recovered', IMPROVED: 'Improved', UNCHANGED: 'Unchanged', DETERIORATED: 'Deteriorated' };
const GENDER: Record<string, string> = { MALE: 'Male', FEMALE: 'Female', OTHER: 'Other', UNKNOWN: 'Not stated' };

export interface DischargeMedication {
  medicineName: string; dose: string; frequency: string; durationDays?: number | null; route?: string | null; timing?: string | null; instructions?: string | null;
}

export interface DischargePdfInput {
  hospitalName: string;
  facility: { name: string; address: string | null; timezone: string };
  doctor: { fullName: string; qualification?: string | null; registrationNumber?: string | null; registrationCouncil?: string | null; specialty?: string | null };
  patient: { fullName: string; uhid: string; gender: string; dateOfBirth: Date; dobEstimated: boolean };
  admission: { admittedAt: Date; dischargedAt: Date; reason: string; ward: string | null; bed: string | null; department: string | null };
  summary: {
    id: string; version: number; replaced: boolean; amendmentReason: string | null;
    presentingComplaints: string | null; finalDiagnosis: string | null; hospitalCourse: string | null; procedures: string | null;
    investigations: string | null; conditionAtDischarge: string | null; disposition: string | null; medications: DischargeMedication[];
    advice: string | null; followUpDate: Date | null; followUpInstructions: string | null;
  };
  allergies: string[];
}

const date = (d: Date, timeZone: string, withTime = false) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone, day: '2-digit', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: true } : {}),
  }).format(d);

/** Calendar days between admission and discharge where the facility is (same day counts as 1). */
export function stayDays(from: Date, to: Date, timeZone: string): number {
  const day = (d: Date) => Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d));
  return Math.max(1, Math.round((day(to) - day(from)) / 86_400_000));
}

/** The printable discharge summary. Only final summaries are rendered; a replaced version is marked on every page. */
export function renderDischargePdf(p: DischargePdfInput): Buffer {
  const tz = p.facility.timezone;
  const s = p.summary;
  const doc = new PdfDocument(`Discharge summary ${p.patient.uhid} v${s.version}`);
  const footer = () => {
    doc.text(48, 806, `Discharge summary ${s.id.slice(0, 8)} - version ${s.version} - ${p.patient.uhid}`, { size: 7.5, gray: 0.45 });
    if (s.replaced) doc.watermark('REPLACED - NOT VALID');
  };
  const flow = new PdfFlow(doc, () => footer());
  footer();
  const { left, right } = flow;

  flow.paragraph(p.hospitalName, { size: 15, bold: true, width: 330 });
  flow.paragraph(p.facility.name + (p.facility.address ? `, ${p.facility.address}` : ''), { size: 9, gray: 0.35, width: 330 });
  doc.textRight(right, 48, 'DISCHARGE SUMMARY', { size: 12, bold: true });
  doc.textRight(right, 64, s.version > 1 ? `Amended (version ${s.version})` : 'Original', { size: 9, gray: 0.35 });
  flow.gap(Math.max(0, 80 - flow.top) + 6);
  flow.rule(0.2, 1);
  flow.gap(8);

  // Patient and stay, side by side.
  const top = flow.top;
  const a = p.admission;
  const age = ageOn(p.patient.dateOfBirth, a.admittedAt, tz);
  doc.text(left, top, p.patient.fullName, { size: 10.5, bold: true });
  doc.text(left, top + 15, `${p.patient.dobEstimated ? 'About ' : ''}${age} years, ${GENDER[p.patient.gender] ?? p.patient.gender}`, { size: 9 });
  doc.text(left, top + 27, `UHID ${p.patient.uhid}`, { size: 9 });
  const px = 300;
  const where = [a.department, a.ward ? `Ward ${a.ward}` : null, a.bed ? `Bed ${a.bed}` : null].filter(Boolean).join(', ');
  doc.text(px, top, `Admitted: ${date(a.admittedAt, tz, true)}`, { size: 9 });
  doc.text(px, top + 12, `Discharged: ${date(a.dischargedAt, tz, true)}`, { size: 9 });
  const days = stayDays(a.admittedAt, a.dischargedAt, tz);
  doc.text(px, top + 24, `Stay: ${days} day${days > 1 ? 's' : ''}`, { size: 9 });
  // Place on up to two lines; long ward or department names must not run off the page.
  const placeLines = where ? wrap(where, right - px, 9).slice(0, 2) : [];
  placeLines.forEach((l, i) => doc.text(px, top + 36 + i * 12, l, { size: 9 }));
  flow.gap(Math.max(44, 36 + placeLines.length * 12 + 6));
  flow.rule();
  flow.gap(8);

  flow.paragraph(`Known allergies: ${p.allergies.length ? p.allergies.join(', ') : 'None recorded'}`, { size: 9.5, bold: p.allergies.length > 0 });
  flow.gap(6);

  const section = (title: string, text: string | null) => {
    if (!text?.trim()) return;
    flow.ensure(40);
    flow.paragraph(title, { size: 10, bold: true });
    flow.paragraph(text, { size: 9.5 });
    flow.gap(8);
  };
  section('Reason for admission', a.reason);
  section('Presenting complaints', s.presentingComplaints);
  section('Final diagnosis', s.finalDiagnosis);
  section('Course in hospital', s.hospitalCourse);
  section('Procedures', s.procedures);
  section('Key investigations', s.investigations);
  section(
    'Condition at discharge',
    [s.disposition ? DISPOSITION_LABELS[s.disposition] : null, s.conditionAtDischarge ? CONDITION_LABELS[s.conditionAtDischarge] : null].filter(Boolean).join('. ') || null,
  );

  if (s.medications.length) {
    flow.ensure(60);
    flow.paragraph('Medicines on discharge', { size: 10, bold: true });
    flow.gap(2);
    const cols = [
      { x: left, width: 16 }, { x: left + 18, width: 180 }, { x: left + 202, width: 80 }, { x: left + 286, width: 110 },
      { x: left + 400, width: 70 }, { x: left + 474, width: right - left - 474 },
    ];
    flow.row(['#', 'Medicine', 'Dose', 'How / when', 'Frequency', 'Days'].map((text, i) => ({ ...cols[i], text, bold: true })), 8.5);
    flow.gap(2);
    flow.rule(0.75);
    flow.gap(5);
    s.medications.forEach((m, n) => {
      const how = [m.route ? ROUTE_LABELS[m.route] : null, m.timing ? TIMING_LABELS[m.timing] : null].filter(Boolean).join(', ') || '-';
      flow.row([
        { ...cols[0], text: `${n + 1}.` }, { ...cols[1], text: m.medicineName, bold: true }, { ...cols[2], text: m.dose },
        { ...cols[3], text: how }, { ...cols[4], text: m.frequency }, { ...cols[5], text: m.durationDays ? String(m.durationDays) : '-' },
      ]);
      if (m.instructions) flow.paragraph(m.instructions, { x: cols[1].x, width: right - cols[1].x, size: 8.5, gray: 0.3 });
      flow.gap(5);
    });
    flow.rule();
    flow.gap(8);
  }

  section('Advice', s.advice);
  if (s.followUpDate || s.followUpInstructions) {
    section('Follow-up', [s.followUpDate ? `Review on ${date(s.followUpDate, 'UTC')}` : null, s.followUpInstructions].filter(Boolean).join('\n'));
  }
  if (s.version > 1 && s.amendmentReason) {
    flow.paragraph(`This version amends version ${s.version - 1}. Reason: ${s.amendmentReason}`, { size: 8.5, gray: 0.35 });
    flow.gap(6);
  }
  if (s.replaced) {
    flow.paragraph('This version was replaced by a later amendment and is not valid.', { size: 9.5, bold: true });
    flow.gap(6);
  }

  // Doctor and signature.
  const d = p.doctor;
  flow.ensure(80);
  flow.gap(30);
  doc.rule(right - 190, flow.top, right, 0.5, 0.3);
  flow.gap(4);
  doc.textRight(right, flow.top, d.fullName, { size: 9, bold: true });
  const lines = [
    [d.qualification, d.specialty].filter(Boolean).join(', ') || null,
    d.registrationNumber ? `Reg. No. ${d.registrationNumber}${d.registrationCouncil ? `, ${d.registrationCouncil}` : ''}` : 'Registration details not recorded',
  ].filter((x): x is string => !!x);
  lines.forEach((l, i) => doc.textRight(right, flow.top + 12 + i * 11, l, { size: 8, gray: 0.45 }));
  return doc.toBuffer();
}
