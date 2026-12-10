'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { ConfirmDialog } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiRequest, type Paged } from '@/lib/client-api';
import { abhaCreateApi } from '@/api/abha-create';
import { abhaAddressRules, addressLocalPart } from './address-rules';
import { LinkedMobileOffer, MobileUpdateOffer } from './mobile-update';
import type { AbhaProfile, AbhaSession, PatientRef } from './types';

type CardImage = { contentType: string; base64: string };

function download(card: CardImage) {
  const bytes = Uint8Array.from(atob(card.base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: card.contentType }));
  const ext = card.contentType.includes('png') ? 'png' : card.contentType.includes('pdf') ? 'pdf' : card.contentType.includes('jpeg') ? 'jpg' : 'txt';
  const a = document.createElement('a');
  a.href = url;
  a.download = `abha-card.${ext}`;
  a.click();
  URL.revokeObjectURL(url);
}

function ProfileDetails({ s }: { s: AbhaSession }) {
  const p = s.profile!;
  const rows: [string, string | null][] = [
    ['ABHA number', p.abhaNumber], ['ABHA address', p.abhaAddress], ['Name', p.fullName], ['Gender', p.gender],
    ['Date of birth', p.dateOfBirth ?? (p.yearOfBirth ? `${p.yearOfBirth} (year only)` : null)], ['Mobile', p.mobile],
    ['Address', [p.address, p.districtName, p.stateName, p.pincode].filter(Boolean).join(', ') || null],
    ['Transaction reference', s.transactionReference],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt className="text-xs text-muted">{k}</dt>
          <dd className="break-words font-medium">{v ?? 'Not provided'}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Choose an ABHA address after enrolment. Rules are re-checked by the server. */
function AddressStep({ session, onUpdated }: { session: AbhaSession; onUpdated: (s: AbhaSession) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [suffix, setSuffix] = useState('sbx');
  // CRT_ABHA_112: an address already in use gets one message and two choices.
  const [taken, setTaken] = useState(false);
  const load = useMutation({
    mutationFn: () => abhaCreateApi.addressSuggestions(session.id),
    onSuccess: (r) => {
      setSuggestions(r.suggestions);
      setSuffix(r.suffix);
      setOpen(true);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const create = useMutation({
    mutationFn: () => abhaCreateApi.createAddress(session.id, value),
    onSuccess: (s) => {
      toast.success('ABHA address created');
      setOpen(false);
      onUpdated(s);
    },
    onError: (e: Error & { code?: string }) => {
      if (e.code === 'ABHA_ADDRESS_EXISTS') setTaken(true);
      else toast.error(e.message);
    },
  });

  const rules = abhaAddressRules(value, suffix);
  const current = session.profile?.abhaAddress ?? null;

  if (!open) {
    return <Button variant="secondary" loading={load.isPending} onClick={() => load.mutate()}>Choose an ABHA address</Button>;
  }
  return (
    <div className="space-y-3 rounded-lg border border-line p-4">
      {suggestions.length ? (
        <div className="space-y-1">
          <p className="text-xs text-muted">Suggested by ABDM, pick one or enter your own:</p>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <Button key={s} size="sm" variant="secondary" onClick={() => { setTaken(false); setValue(addressLocalPart(s)); }}>{s}</Button>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted">ABDM returned no suggestions. Enter an ABHA address of your own.</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={`ABHA address (without @${suffix})`} htmlFor="newAddress">
          <Input
            id="newAddress" value={value} aria-describedby="addressRules"
            onChange={(e) => { setTaken(false); setValue(e.target.value.trim().toLowerCase()); }}
          />
        </Field>
        <ul id="addressRules" aria-label="ABHA address rules" className="space-y-0.5 text-xs">
          {rules.map(({ text, ok }) => (
            <li key={text} className={ok ? 'text-success' : 'text-danger'}>{ok ? '✓' : '✗'} {text}</li>
          ))}
        </ul>
      </div>
      <Button loading={create.isPending} disabled={!rules.every((r) => r.ok)} onClick={() => create.mutate()}>Create address</Button>
      {taken ? (
        <div role="alert" className="space-y-2 rounded-lg border border-warning bg-warning-soft p-3 text-sm">
          <p className="font-medium">ABHA address already exists.</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm" variant="secondary"
              onClick={() => { setTaken(false); setOpen(false); toast.success(current ? `Continuing with ${current}` : 'Continuing with the existing ABHA address'); }}
            >
              {current ? `Proceed with the existing ABHA address (${current})` : 'Proceed with the existing ABHA address'}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => { setTaken(false); setValue(''); }}>Create a new ABHA address</Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Enrolment only: a communication mobile different from the Aadhaar one must be verified by its own OTP. */
function MobileStep({ session, onUpdated }: { session: AbhaSession; onUpdated: (s: AbhaSession) => void }) {
  const toast = useToast();
  const required = session.mobileVerificationRequired;
  const [mobile, setMobile] = useState(session.pendingMobile ?? '');
  const [otp, setOtp] = useState('');
  const [sent, setSent] = useState<{ mobile: string; resendsLeft: number; resendAvailableAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const wait = sent ? Math.max(0, Math.ceil((new Date(sent.resendAvailableAt).getTime() - now) / 1000)) : 0;

  const send = useMutation({
    mutationFn: () =>
      abhaCreateApi.sendMobileOtp(session.id, mobile),
    onSuccess: (r) => {
      setError(null);
      setSent({ mobile, resendsLeft: r.resendsLeft, resendAvailableAt: r.resendAvailableAt });
      toast.success(r.message);
    },
    onError: (e: Error) => setError(e.message),
  });
  const confirm = useMutation({
    mutationFn: () => abhaCreateApi.verifyMobileOtp(session.id, sent!.mobile, otp),
    onSuccess: (s) => {
      toast.success('Mobile number verified');
      setSent(null);
      setOtp('');
      setError(null);
      onUpdated(s);
    },
    onError: (e: Error) => setError(e.message),
  });

  const body = (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Mobile" htmlFor="commMobile">
          <Input id="commMobile" inputMode="numeric" maxLength={10} value={mobile} onChange={(e) => setMobile(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Button variant="secondary" loading={send.isPending} disabled={mobile.length !== 10 || (wait > 0 && sent?.mobile === mobile)} onClick={() => send.mutate()}>
          {sent && sent.mobile === mobile ? (wait > 0 ? `Resend OTP in ${wait}s` : 'Resend OTP') : 'Send OTP'}
        </Button>
        {sent ? <span className="pb-2 text-xs text-muted">{sent.resendsLeft} resend(s) left</span> : null}
      </div>
      {sent ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field label={`OTP sent to ${sent.mobile}`} htmlFor="commOtp">
            <Input id="commOtp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Button loading={confirm.isPending} disabled={otp.length !== 6} onClick={() => confirm.mutate()}>Verify mobile</Button>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
    </div>
  );

  if (required) {
    return (
      <section className="rounded-lg border border-warning bg-warning-soft p-4 text-sm">
        <p className="font-semibold">Verify the communication mobile to continue</p>
        <p className="mt-1">
          This number could not be confirmed as the Aadhaar-linked mobile, so it needs its own OTP. The ABHA address, card and patient
          registration open after it is verified.
        </p>
        {session.profile?.abhaNumber ? (
          <p className="mt-1 text-muted">
            ABHA number <strong>{session.profile.abhaNumber}</strong> has already been created. If the OTP cannot be completed now, verify
            it later under Existing ABHA. Do not create it again.
          </p>
        ) : null}
        {body}
      </section>
    );
  }
  return (
    <details className="rounded-lg border border-line p-4 text-sm">
      <summary className="cursor-pointer font-medium">Change the communication mobile</summary>
      {body}
    </details>
  );
}

/** ABHA details beside what the hospital record holds, with differences highlighted. */
function Comparison({ profile, record }: { profile: AbhaProfile; record: NonNullable<AbhaSession['existingPatient']> }) {
  const rows: [string, string | null, string | null][] = [
    ['Name', profile.fullName, record.fullName],
    ['Gender', profile.gender, record.gender],
    ['Date of birth', profile.dateOfBirth, record.dateOfBirth],
    ['Mobile', profile.mobile, record.phone],
    ['Address', profile.address, record.address],
  ];
  const same = (a: string, b: string) => a.toLowerCase().replace(/^\+91/, '') === b.toLowerCase().replace(/^\+91/, '');
  return (
    <table className="mt-2 w-full text-left text-xs">
      <thead>
        <tr>
          <th className="py-1 pr-2">Field</th>
          <th className="pr-2">From ABHA</th>
          <th>Hospital record</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, abha, mine]) => (
          <tr key={label} className={abha && mine && !same(abha, mine) ? 'border-t border-line font-semibold' : 'border-t border-line'}>
            <td className="py-1 pr-2">{label}</td>
            <td className="pr-2">{abha ?? '—'}</td>
            <td>
              {mine ?? '—'}
              {abha && mine && !same(abha, mine) ? ' (differs)' : ''}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Staff review the ABHA details, then register a new patient or link an existing one. */
function RegisterOrLink({ session, facilityId, presetPatientId, canRegister, onUpdated }: {
  session: AbhaSession;
  onUpdated: (s: AbhaSession) => void;
  facilityId: string;
  presetPatientId?: string;
  canRegister: boolean;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const p = session.profile!;
  const [form, setForm] = useState({
    fullName: p.fullName ?? '',
    dateOfBirth: p.dateOfBirth ?? '',
    gender: p.gender ?? '',
    phone: p.mobile ?? '',
    address: [p.address, p.districtName, p.stateName, p.pincode].filter(Boolean).join(', ').slice(0, 500),
  });
  const [linkedTo, setLinkedTo] = useState<PatientRef | { id: string; uhid?: string } | null>(
    session.patientId ? { id: session.patientId } : null,
  );
  // Set when registration succeeded but linking did not, so a retry never registers twice.
  const [created, setCreated] = useState<PatientRef | null>(null);
  const [mismatch, setMismatch] = useState<{ patientId: string; message: string } | null>(null);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<PatientRef[] | null>(null);

  const link = useMutation({
    mutationFn: ({ patientId, confirmMismatch }: { patientId: string; confirmMismatch?: boolean }) =>
      apiRequest(`abdm/patients/${patientId}/link`, { method: 'POST', body: { sessionId: session.id, confirmMismatch } }),
    onSuccess: (_r, v) => {
      setMismatch(null);
      setLinkedTo(created?.id === v.patientId ? created : { id: v.patientId });
      toast.success('ABHA linked to the patient');
      void qc.invalidateQueries({ queryKey: ['list', 'patients'] });
      void qc.invalidateQueries({ queryKey: ['patient-abha', v.patientId] });
    },
    onError: (e: ApiError, v) => {
      if (e.code === 'PROFILE_MISMATCH') setMismatch({ patientId: v.patientId, message: e.message });
      else toast.error(e.message);
    },
  });

  const register = useMutation({
    mutationFn: (confirmDuplicate?: boolean) =>
      apiRequest<PatientRef>('patients', {
        method: 'POST',
        body: { ...form, address: form.address || undefined, facilityId, confirmDuplicate },
      }),
    onSuccess: (patient) => {
      setDuplicate(null);
      setCreated(patient);
      link.mutate({ patientId: patient.id });
    },
    onError: (e: ApiError) => (e.code === 'POSSIBLE_DUPLICATE' ? setDuplicate(e.message) : toast.error(e.message)),
  });

  const lookup = useMutation({
    mutationFn: () => apiRequest<Paged<PatientRef>>('patients', { query: { q: search, pageSize: 5 } }),
    onSuccess: (r) => setFound(r.items),
    onError: (e: Error) => toast.error(e.message),
  });

  if (linkedTo) {
    return (
      <div className="space-y-3">
        <p role="status" className="rounded-lg bg-success-soft p-3 text-sm">
          Linked to patient {linkedTo.uhid ? <strong>{linkedTo.uhid}</strong> : 'record'}.{' '}
          <Link className="font-semibold text-primary underline" href={`/patients${linkedTo.uhid ? `?q=${linkedTo.uhid}` : ''}`}>Open patients</Link>
        </p>
        <LinkedMobileOffer session={session} patientId={linkedTo.id} onUpdated={onUpdated} />
      </div>
    );
  }

  const linkButton = (r: { id: string }, label: string) => (
    <Button size="sm" loading={link.isPending} onClick={() => link.mutate({ patientId: r.id })}>{label}</Button>
  );
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const complete = form.fullName.trim().length >= 2 && form.dateOfBirth && form.gender && /^\+?\d{7,15}$/.test(form.phone);

  return (
    <div className="space-y-4">
      {session.existingPatient ? (
        <div className="rounded-lg border border-warning bg-warning-soft p-3 text-sm">
          <p role="alert" className="font-medium">This ABHA profile is already linked to HMIS Beneficiary ID.</p>
          <p>Hospital patient ID {session.existingPatient.uhid}. Do not register again.</p>
          <Comparison profile={p} record={session.existingPatient} />
          <div className="mt-2">
            <MobileUpdateOffer session={session} recordPhone={session.existingPatient.phone} onUpdated={onUpdated} />
          </div>
          <div className="mt-2">{linkButton(session.existingPatient, 'Refresh this link')}</div>
        </div>
      ) : null}
      {presetPatientId ? <div>{linkButton({ id: presetPatientId }, 'Link to the selected patient')}</div> : null}
      {created ? (
        <div role="alert" className="rounded-lg border border-warning bg-warning-soft p-3 text-sm">
          <p>Patient {created.uhid} is registered but the ABHA is not linked yet.</p>
          <div className="mt-2">{linkButton(created, 'Retry linking')}</div>
        </div>
      ) : null}

      {!session.existingPatient && !created ? (
        <>
          {session.candidates.length > 0 ? (
            <div className="rounded-lg border border-line p-3 text-sm">
              <p className="font-medium">Possible existing records</p>
              {session.candidates.map((c) => (
                <div key={c.id} className="mt-2 flex items-center justify-between gap-2">
                  <span>{c.fullName} ({c.uhid})</span>
                  {linkButton(c, 'Link to this patient')}
                </div>
              ))}
            </div>
          ) : null}
          <div className="rounded-lg border border-line p-3">
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (search.trim().length >= 2) lookup.mutate();
              }}
            >
              <Field label="Link to another existing patient" htmlFor="linkSearch">
                <Input id="linkSearch" placeholder="Name, UHID or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
              </Field>
              <Button type="submit" variant="secondary" loading={lookup.isPending}>Search</Button>
            </form>
            {found?.length === 0 ? <p className="mt-2 text-sm text-muted">No patients found.</p> : null}
            {found?.map((c) => (
              <div key={c.id} className="mt-2 flex items-center justify-between gap-2 text-sm">
                <span>{c.fullName} ({c.uhid})</span>
                {linkButton(c, 'Link')}
              </div>
            ))}
          </div>

          {canRegister && !presetPatientId ? (
            <form
              className="space-y-3 rounded-lg border border-line p-3"
              onSubmit={(e) => {
                e.preventDefault();
                register.mutate(undefined);
              }}
            >
              <p className="text-sm font-medium">Register as a new patient (review before saving)</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {/* M1 screen rule: name, date of birth and gender that came from ABHA are read only. */}
                <Field label="Full name" htmlFor="rName"><Input id="rName" value={form.fullName} readOnly={!!p.fullName} onChange={set('fullName')} /></Field>
                <Field label="Date of birth" htmlFor="rDob"><Input id="rDob" type="date" value={form.dateOfBirth} readOnly={!!p.dateOfBirth} onChange={set('dateOfBirth')} /></Field>
                <Field label="Gender" htmlFor="rGender">
                  <Select id="rGender" value={form.gender} disabled={!!p.gender} onChange={set('gender')}>
                    <option value="">Select</option>
                    <option value="MALE">Male</option>
                    <option value="FEMALE">Female</option>
                    <option value="OTHER">Other</option>
                    <option value="UNDISCLOSED">Prefer not to say</option>
                  </Select>
                </Field>
                <Field label="Mobile number" htmlFor="rPhone"><Input id="rPhone" inputMode="tel" value={form.phone} onChange={set('phone')} /></Field>
              </div>
              <Field label="Address" htmlFor="rAddress"><Input id="rAddress" value={form.address} onChange={set('address')} /></Field>
              {duplicate ? (
                <div role="alert" className="rounded-lg bg-warning-soft p-3 text-sm">
                  <p>{duplicate}. Check the records above first.</p>
                  <Button size="sm" variant="secondary" className="mt-2" onClick={() => register.mutate(true)}>
                    This is a different patient, register anyway
                  </Button>
                </div>
              ) : null}
              <Button type="submit" loading={register.isPending} disabled={!complete}>Register and link ABHA</Button>
            </form>
          ) : null}
        </>
      ) : null}

      <ConfirmDialog
        open={!!mismatch}
        title="Details do not match"
        message={mismatch?.message ?? ''}
        confirmLabel="Same person, link anyway"
        danger
        loading={link.isPending}
        onClose={() => setMismatch(null)}
        onConfirm={() => mismatch && link.mutate({ patientId: mismatch.patientId, confirmMismatch: true })}
      />
    </div>
  );
}

export function AbhaResult({ session, facilityId, presetPatientId, canRegister, onUpdated, onRestart }: {
  session: AbhaSession;
  facilityId: string;
  presetPatientId?: string;
  canRegister: boolean;
  onUpdated: (s: AbhaSession) => void;
  onRestart: () => void;
}) {
  const toast = useToast();
  // CRT_ABHA_114: the card is shown as ABDM returned it, and downloaded from that same copy.
  const [cardImage, setCardImage] = useState<CardImage | null>(null);
  const card = useMutation({
    mutationFn: () => abhaCreateApi.card(session.id),
    onSuccess: setCardImage,
    onError: (e: Error) => toast.error(e.message),
  });
  // The QR code is shown as ABDM returns it, never redrawn here.
  const [qr, setQr] = useState<string | null>(null);
  const showQr = useMutation({
    mutationFn: () => apiRequest<{ contentType: string; base64: string }>(`abdm/sessions/${session.id}/qr`),
    onSuccess: (r) => (r.contentType.startsWith('image/') ? setQr(`data:${r.contentType};base64,${r.base64}`) : toast.error('ABDM did not return an image')),
    onError: (e: Error) => toast.error(e.message),
  });
  const byAddress = session.method.startsWith('ADDRESS_');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="success">Verified</Badge>
        {session.simulated ? <Badge tone="warning">Simulated, not a real ABHA</Badge> : null}
        {session.purpose === 'ENROL' ? <Badge tone="info">{session.isNew ? 'New ABHA created' : 'ABHA already existed'}</Badge> : null}
        <span className="text-sm text-muted">{session.message}</span>
      </div>
      <ProfileDetails s={session} />
      <div className="flex flex-wrap gap-2">
        {!session.mobileVerificationRequired && session.profile?.kycVerified !== false ? (
          <Button variant="secondary" loading={card.isPending} onClick={() => card.mutate()}>View ABHA card</Button>
        ) : null}
        {!session.mobileVerificationRequired && session.profile?.kycVerified === false ? (
          <p role="status" className="text-sm text-muted">This ABHA is not KYC verified, so its card cannot be downloaded. The card needs KYC verified details.</p>
        ) : null}
        {!session.mobileVerificationRequired && !byAddress ? (
          <Button variant="secondary" loading={showQr.isPending} onClick={() => showQr.mutate()}>Show ABHA QR code</Button>
        ) : null}
        <Button variant="ghost" onClick={onRestart}>Start another</Button>
      </div>
      {cardImage ? (
        <div className="space-y-2 rounded-lg border border-line p-3">
          {cardImage.contentType.startsWith('image/') ? (
            // eslint-disable-next-line @next/next/no-img-element -- the card image ABDM returned, as a data URL
            <img src={`data:${cardImage.contentType};base64,${cardImage.base64}`} alt="ABHA card" className="max-w-full rounded border border-line" />
          ) : cardImage.contentType.includes('pdf') ? (
            <object data={`data:application/pdf;base64,${cardImage.base64}`} type="application/pdf" aria-label="ABHA card" className="h-96 w-full" />
          ) : (
            <p className="text-sm text-muted">ABDM returned the card as {cardImage.contentType}, which cannot be shown here. Download it to open it.</p>
          )}
          <div className="flex gap-2">
            <Button size="sm" onClick={() => download(cardImage)}>Download ABHA card</Button>
            <Button size="sm" variant="ghost" onClick={() => setCardImage(null)}>Hide</Button>
          </div>
        </div>
      ) : null}
      {qr ? (
        <div className="flex items-start gap-3 rounded-lg border border-line p-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- the image ABDM returned, as a data URL */}
          <img src={qr} alt="ABHA QR code" className="h-40 w-40 object-contain" />
          <Button size="sm" variant="ghost" onClick={() => setQr(null)}>Hide</Button>
        </div>
      ) : null}
      {session.purpose === 'ENROL' ? <MobileStep session={session} onUpdated={onUpdated} /> : null}
      {!session.mobileVerificationRequired ? (
        <>
          {session.purpose === 'ENROL' ? <AddressStep session={session} onUpdated={onUpdated} /> : null}
          {/* Mounted only now, so the form is filled with the verified mobile. */}
          <RegisterOrLink
            key={session.id}
            session={session}
            facilityId={facilityId}
            presetPatientId={presetPatientId}
            canRegister={canRegister}
            onUpdated={onUpdated}
          />
        </>
      ) : null}
    </div>
  );
}
