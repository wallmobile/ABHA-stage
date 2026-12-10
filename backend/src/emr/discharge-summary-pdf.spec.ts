import { renderDischargePdf, stayDays, type DischargePdfInput } from './discharge-summary-pdf';

const base: DischargePdfInput = {
  hospitalName: 'Test Hospital',
  facility: { name: 'Main', address: null, timezone: 'Asia/Kolkata' },
  doctor: { fullName: 'Dr. A' },
  patient: { fullName: 'Patient One', uhid: 'UH1', gender: 'MALE', dateOfBirth: new Date('1980-01-01T00:00:00Z'), dobEstimated: false },
  admission: { admittedAt: new Date('2030-05-10T05:00:00Z'), dischargedAt: new Date('2030-05-15T05:00:00Z'), reason: 'Fever', ward: null, bed: null, department: null },
  summary: {
    id: '00000000-0000-4000-8000-000000000001', version: 1, replaced: false, amendmentReason: null, presentingComplaints: null,
    finalDiagnosis: 'Typhoid fever', hospitalCourse: 'Improved', procedures: null, investigations: null, conditionAtDischarge: 'RECOVERED',
    disposition: 'ROUTINE', medications: [], advice: null, followUpDate: null, followUpInstructions: null,
  },
  allergies: [],
};
const text = (b: Buffer) => b.toString('latin1');

describe('discharge summary PDF', () => {
  it('counts stay days on the facility calendar', () => {
    expect(stayDays(new Date('2030-05-15T03:00:00Z'), new Date('2030-05-15T10:00:00Z'), 'Asia/Kolkata')).toBe(1); // same day
    // 23:30 IST on the 14th to 00:30 IST on the 15th: one night, although UTC shows the same date.
    expect(stayDays(new Date('2030-05-14T18:00:00Z'), new Date('2030-05-14T19:00:00Z'), 'Asia/Kolkata')).toBe(1);
    expect(stayDays(new Date('2030-05-10T05:00:00Z'), new Date('2030-05-15T05:00:00Z'), 'Asia/Kolkata')).toBe(5);
  });

  it('marks only a replaced version as not valid, and omits empty sections', () => {
    const ok = text(renderDischargePdf(base));
    expect(ok).toContain('(Typhoid fever)');
    expect(ok).not.toContain('NOT VALID');
    expect(ok).not.toContain('(Medicines on discharge)');
    expect(ok).not.toContain('(Procedures)');
    expect(ok).toContain('(Registration details not recorded)');
    const old = text(renderDischargePdf({ ...base, summary: { ...base.summary, replaced: true } }));
    expect(old).toContain('REPLACED - NOT VALID');
  });

  it('wraps a long ward and department instead of running off the page', () => {
    const long = text(renderDischargePdf({
      ...base, admission: { ...base.admission, department: 'Department of Pulmonary and Critical Care Medicine', ward: 'Respiratory Intensive Care Unit East Wing', bed: 'RICU-12' },
    }));
    expect(long).toMatch(/\(Department of Pulmonary and Critical Care Medicine, Ward\)?/);
    expect(long).toContain('Bed RICU-12');
  });
});
