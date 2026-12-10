import { careContextDisplay, dayLabel, groupForLinking, nextLinkStatus } from './care-contexts';

describe('care contexts', () => {
  it('names the visit by its day where the facility is, with no clinical detail', () => {
    // 01:30 on 15 Sep in India is still 14 Sep in UTC.
    expect(dayLabel(new Date('2030-09-14T20:00:00Z'), 'Asia/Kolkata')).toBe('15 Sep 2030');
    expect(dayLabel(new Date('2030-01-05T02:00:00Z'), 'Asia/Kolkata')).toBe('05 Jan 2030');
    expect(careContextDisplay('OPD', new Date('2030-05-15T02:00:00Z'), 'Asia/Kolkata', 'Main Campus')).toBe('OPD visit on 15 May 2030, Main Campus');
    expect(careContextDisplay('IPD', new Date('2030-05-15T02:00:00Z'), 'Asia/Kolkata', 'Main Campus')).toBe('Admission on 15 May 2030, Main Campus');
  });

  it('reaches LINKED only through ABDM confirmation, and ignores events that do not apply', () => {
    expect(nextLinkStatus('NOT_LINKED', 'LINK_REQUESTED')).toBe('INITIATED');
    expect(nextLinkStatus('INITIATED', 'AWAITING_PATIENT')).toBe('PENDING_VERIFICATION');
    expect(nextLinkStatus('PENDING_VERIFICATION', 'ABDM_CONFIRMED')).toBe('LINKED');
    expect(nextLinkStatus('INITIATED', 'ABDM_CONFIRMED')).toBe('LINKED');
    expect(nextLinkStatus('NOT_LINKED', 'ABDM_CONFIRMED')).toBeNull(); // a confirmation for a link never asked for
    expect(nextLinkStatus('LINKED', 'ABDM_REJECTED')).toBeNull(); // a late failure does not undo a link
    expect(nextLinkStatus('LINKED', 'LINK_REQUESTED')).toBeNull();
    expect(nextLinkStatus('PENDING_VERIFICATION', 'EXPIRED')).toBe('EXPIRED');
    expect(nextLinkStatus('EXPIRED', 'LINK_REQUESTED')).toBe('INITIATED');
    expect(nextLinkStatus('FAILED', 'LINK_REQUESTED')).toBe('INITIATED');
  });

  it('groups care contexts by HI type the way ABDM linking messages expect', () => {
    const patient = { referenceNumber: 'UH0000001', display: 'Asha Verma' };
    const groups = groupForLinking(patient, [
      { referenceNumber: 'a', display: 'OPD visit on 15 May 2030, Main', hiTypes: ['OPConsultation', 'Prescription', 'Prescription'] },
      { referenceNumber: 'b', display: 'OPD visit on 20 May 2030, Main', hiTypes: ['Prescription'] },
      { referenceNumber: 'c', display: 'OPD visit on 21 May 2030, Main', hiTypes: [] },
    ]);
    expect(groups).toEqual([
      { ...patient, hiType: 'OPConsultation', count: 1, careContexts: [{ referenceNumber: 'a', display: 'OPD visit on 15 May 2030, Main' }] },
      { ...patient, hiType: 'Prescription', count: 2, careContexts: [{ referenceNumber: 'a', display: 'OPD visit on 15 May 2030, Main' }, { referenceNumber: 'b', display: 'OPD visit on 20 May 2030, Main' }] },
    ]);
  });
});
