'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, PageHeader } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/form';
import { EmptyState } from '@/components/ui/states';
import { ApiError, apiRequest } from '@/lib/client-api';
import { abhaCreateApi } from '@/api/abha-create';
import { AADHAAR_INVALID_MESSAGE, aadhaarError, isValidAadhaar, maskAadhaar } from '@/lib/aadhaar';
import type { FacilityOption } from '@/lib/hooks';
import { AbhaResult } from './abha-result';
import { ConsentForm, EMPTY_CONSENT, type ConsentState } from './consent';
import { FaceStep } from './face-step';
import { OtpStep } from './otp-step';
import type { AbhaSession } from './types';

type Tab = 'verify' | 'create';

const METHOD_LABELS: Record<string, string> = {
  ABHA_OTP: 'OTP to ABHA-linked mobile',
  AADHAAR_OTP: 'OTP to Aadhaar-linked mobile',
  ADDRESS_MOBILE_OTP: 'OTP to ABHA-linked mobile',
  ADDRESS_AADHAAR_OTP: 'OTP to Aadhaar-linked mobile',
};

type By = 'number' | 'address' | 'aadhaar' | 'mobile' | 'mobileLogin';

function Flow({ tab, facilityId, workerName, presetPatientId, canRegister, initialAadhaar = '', onCreate }: {
  tab: Tab;
  /** Carried over from a login that found no ABHA, so it is not typed twice. */
  initialAadhaar?: string;
  onCreate: (aadhaar: string) => void;
  facilityId: string;
  workerName: string;
  presetPatientId?: string;
  canRegister: boolean;
}) {
  const [session, setSession] = useState<AbhaSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Aadhaar is held only in this component's memory (needed to resend) and cleared as soon as it is used.
  const [aadhaar, setAadhaar] = useState(initialAadhaar);
  const [showAadhaar, setShowAadhaar] = useState(false);
  const [consent, setConsent] = useState<ConsentState>(EMPTY_CONSENT);
  const [patientName, setPatientName] = useState('');
  const [mobile, setMobile] = useState('');
  const [by, setBy] = useState<By>('number');
  const [createMethod, setCreateMethod] = useState<'otp' | 'face'>('otp');
  const [notFound, setNotFound] = useState(false);
  const [choice, setChoice] = useState<number | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [method, setMethod] = useState('ABHA_OTP');
  const [addressMethods, setAddressMethods] = useState<string[] | null>(null);

  const reset = () => {
    setSession(null);
    setError(null);
    setAadhaar('');
    setMobile('');
    setIdentifier('');
    setAddressMethods(null);
    setConsent(EMPTY_CONSENT);
    setNotFound(false);
    setChoice(null);
  };

  const onError = (e: ApiError) => {
    setError(e.message);
    setNotFound(e.code === 'ABDM_NOT_FOUND');
    // Refresh so an expired or failed session is shown as such.
    if (session) void abhaCreateApi.session(session.id).then(setSession).catch(() => undefined);
  };
  const onSession = (s: AbhaSession) => {
    setError(null);
    setSession(s);
    if (s.status === 'VERIFIED') setAadhaar('');
  };

  const start = useMutation({
    mutationFn: () =>
      tab === 'create'
        ? createMethod === 'face'
          ? abhaCreateApi.startWithFace({ facilityId, aadhaar, consent: { ...consent, beneficiaryName: patientName || undefined } })
          : abhaCreateApi.startWithAadhaar({ facilityId, aadhaar, consent: { ...consent, beneficiaryName: patientName || undefined } })
        : by === 'mobile'
          ? apiRequest<AbhaSession>('abdm/find/search', { method: 'POST', body: { facilityId, mobile: identifier } })
          : by === 'mobileLogin'
            ? apiRequest<AbhaSession>('abdm/verify/otp', { method: 'POST', body: { facilityId, method: 'MOBILE_NUMBER_OTP', mobile: identifier } })
          : apiRequest<AbhaSession>('abdm/verify/otp', {
              method: 'POST',
              body:
                by === 'number' ? { facilityId, method, abhaNumber: identifier }
                : by === 'address' ? { facilityId, method, abhaAddress: identifier }
                : { facilityId, method: 'AADHAAR_NUMBER_OTP', aadhaar },
            }),
    onSuccess: onSession,
    onError,
  });
  const search = useMutation({
    mutationFn: () => apiRequest<{ methods: string[] }>('abdm/address/search', { method: 'POST', body: { facilityId, abhaAddress: identifier } }),
    onSuccess: (r) => {
      setError(r.methods.length ? null : 'This ABHA address offers no OTP login method.');
      setAddressMethods(r.methods);
      setMethod(r.methods[0] ?? '');
    },
    onError,
  });
  const choose = useMutation({
    mutationFn: () => apiRequest<AbhaSession>(`abdm/find/${session!.id}/otp`, { method: 'POST', body: { index: choice } }),
    onSuccess: onSession,
    onError,
  });
  const select = useMutation({
    mutationFn: () => apiRequest<AbhaSession>(`abdm/verify/${session!.id}/select`, { method: 'POST', body: { index: choice } }),
    onSuccess: onSession,
    onError,
  });
  const verify = useMutation({
    mutationFn: (otp: string) =>
      tab === 'create'
        ? abhaCreateApi.verifyAadhaarOtp(session!.id, otp, mobile)
        : apiRequest<AbhaSession>(`abdm/verify/${session!.id}/confirm`, { method: 'POST', body: { otp } }),
    onSuccess: onSession,
    onError,
  });
  const resend = useMutation({
    mutationFn: () =>
      tab === 'create'
        ? abhaCreateApi.resendAadhaarOtp(session!.id, aadhaar)
        : apiRequest<AbhaSession>(`abdm/verify/${session!.id}/resend`, {
            method: 'POST',
            body: session!.method === 'AADHAAR_NUMBER_OTP' ? { aadhaar } : {},
          }),
    onSuccess: onSession,
    onError,
  });

  if (session?.status === 'VERIFIED') {
    return (
      <AbhaResult
        session={session} facilityId={facilityId} presetPatientId={presetPatientId} canRegister={canRegister}
        onUpdated={setSession} onRestart={reset}
      />
    );
  }
  if (session && session.status !== 'PENDING') {
    return (
      <div role="alert" className="space-y-3">
        <p className="font-medium">{session.status === 'EXPIRED' ? 'Expired' : 'Failed'}</p>
        <p className="text-sm text-muted">{error ?? 'This request can no longer be used.'}</p>
        <div className="flex flex-wrap gap-2">
          {notFound && (session.method === 'AADHAAR_NUMBER_OTP' || session.method === 'MOBILE_NUMBER_OTP') ? <Button onClick={() => onCreate(aadhaar)}>Create ABHA</Button> : null}
          <Button variant="secondary" onClick={reset}>Start again</Button>
        </div>
      </div>
    );
  }
  if (session?.method === 'FACE_AUTH' && session.status === 'PENDING') {
    return (
      <FaceStep
        key={session.id} session={session} aadhaar={aadhaar} onCreated={onSession} onCancel={reset}
        // CRT_ABHA_109_FA: a new QR code on the consent and Aadhaar number already given.
        onRetry={() => start.mutate()} retrying={start.isPending}
      />
    );
  }
  if (session?.accountSelection && session.choices) {
    return (
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (choice !== null) select.mutate();
        }}
      >
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">The OTP is verified. Choose which ABHA to open.</legend>
          {session.choices.map((c) => (
            <label key={c.index} className="flex cursor-pointer items-center gap-3 rounded-lg border border-line p-3 text-sm">
              <input type="radio" name="abha" checked={choice === c.index} onChange={() => setChoice(c.index)} />
              <span>
                <span className="block font-medium">{c.name}</span>
                <span className="text-muted">{c.abhaNumberMasked}{c.gender ? ` · ${c.gender}` : ''}{c.kycVerified ? ' · KYC verified' : ''}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
        <div className="flex gap-2">
          <Button type="submit" loading={select.isPending} disabled={choice === null}>Open ABHA</Button>
          <Button variant="ghost" onClick={reset}>Start again</Button>
        </div>
      </form>
    );
  }
  if (session?.choices && session.chosenIndex === null) {
    return (
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (choice !== null) choose.mutate();
        }}
      >
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">Choose the patient&apos;s ABHA. No OTP has been sent yet.</legend>
          {session.choices.map((c) => (
            <label key={c.index} className="flex cursor-pointer items-center gap-3 rounded-lg border border-line p-3 text-sm">
              <input type="radio" name="abha" checked={choice === c.index} onChange={() => setChoice(c.index)} />
              <span>
                <span className="block font-medium">{c.name}</span>
                <span className="text-muted">{c.abhaNumberMasked}{c.gender ? ` · ${c.gender}` : ''}{c.kycVerified ? ' · KYC verified' : ''}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
        <div className="flex gap-2">
          <Button type="submit" loading={choose.isPending} disabled={choice === null}>Send OTP</Button>
          <Button variant="ghost" onClick={reset}>Start again</Button>
        </div>
      </form>
    );
  }
  if (session) {
    return (
      <OtpStep
        session={session} error={error} verifying={verify.isPending} resending={resend.isPending}
        onVerify={(otp) => verify.mutate(otp)} onResend={() => resend.mutate()} onCancel={reset}
        extraValid={tab !== 'create' || /^[6-9]\d{9}$/.test(mobile)}
        extra={
          tab === 'create' ? (
            <Field label="Communication mobile (10 digits)" htmlFor="enrolMobile">
              <Input id="enrolMobile" inputMode="numeric" maxLength={10} value={mobile} onChange={(e) => setMobile(e.target.value.replace(/\D/g, ''))} />
            </Field>
          ) : null
        }
      />
    );
  }

  if (tab === 'create') {
    const agreed = Object.values(consent).every(Boolean);
    const aadhaarInvalid = aadhaarError(aadhaar);
    return (
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!isValidAadhaar(aadhaar)) return setError(AADHAAR_INVALID_MESSAGE);
          start.mutate();
        }}
      >
        <Field label="Method" htmlFor="createMethod">
          <Select id="createMethod" value={createMethod} onChange={(e) => setCreateMethod(e.target.value as 'otp' | 'face')}>
            <option value="otp">Aadhaar OTP</option>
            <option value="face">Face authentication (QR code, on the patient&apos;s phone)</option>
          </Select>
        </Field>
        <p className="text-xs text-muted">Fingerprint or iris, demographic and driving licence enrolment are not available.</p>
        <Field label="Patient name (for the consent statement)" htmlFor="benName">
          <Input id="benName" value={patientName} onChange={(e) => setPatientName(e.target.value)} />
        </Field>
        <ConsentForm value={consent} onChange={setConsent} workerName={workerName} beneficiaryName={patientName} />
        <Field label="Aadhaar number" htmlFor="aadhaar" error={aadhaarInvalid ?? error ?? undefined} hint={isValidAadhaar(aadhaar) ? `Entered: ${maskAadhaar(aadhaar)}. Sent encrypted to ABDM. It is not stored.` : 'Sent encrypted to ABDM. It is not stored.'}>
          <div className="flex gap-2">
            <Input
              id="aadhaar" type={showAadhaar ? 'text' : 'password'} inputMode="numeric" autoComplete="off" value={aadhaar}
              disabled={!agreed} onChange={(e) => setAadhaar(e.target.value)}
            />
            <Button variant="secondary" onClick={() => setShowAadhaar((v) => !v)}>{showAadhaar ? 'Hide' : 'Show'}</Button>
          </div>
        </Field>
        <Button type="submit" loading={start.isPending} disabled={!agreed}>{createMethod === 'face' ? 'I agree, show QR code' : 'I agree, send OTP'}</Button>
      </form>
    );
  }

  const methods = by === 'number' ? ['ABHA_OTP', 'AADHAAR_OTP'] : by === 'address' ? (addressMethods ?? []) : [];
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (by === 'address' && !addressMethods) search.mutate();
        else if (by === 'aadhaar' && !isValidAadhaar(aadhaar)) setError(AADHAAR_INVALID_MESSAGE);
        else if ((by === 'mobile' || by === 'mobileLogin') && !/^[6-9]\d{9}$/.test(identifier)) setError('Please enter a valid mobile number.');
        else start.mutate();
      }}
    >
      <Field label="Identify by" htmlFor="by">
        <Select
          id="by" value={by}
          onChange={(e) => {
            const next = e.target.value as By;
            setBy(next);
            setIdentifier('');
            setAddressMethods(null);
            setError(null);
            setNotFound(false);
            setAadhaar('');
            setMethod(next === 'number' ? 'ABHA_OTP' : '');
          }}
        >
          <option value="number">ABHA number</option>
          <option value="address">ABHA address</option>
          <option value="aadhaar">Aadhaar number</option>
          <option value="mobile">Mobile number (find ABHA)</option>
          <option value="mobileLogin">Mobile number (OTP first, then choose the ABHA)</option>
        </Select>
      </Field>
      {by === 'aadhaar' ? (
        <Field label="Aadhaar number" htmlFor="loginAadhaar" error={aadhaarError(aadhaar) ?? error ?? undefined} hint="Sent encrypted to ABDM. It is not stored.">
          <div className="flex gap-2">
            <Input id="loginAadhaar" type={showAadhaar ? 'text' : 'password'} inputMode="numeric" autoComplete="off" value={aadhaar} onChange={(e) => setAadhaar(e.target.value)} />
            <Button variant="secondary" onClick={() => setShowAadhaar((v) => !v)}>{showAadhaar ? 'Hide' : 'Show'}</Button>
          </div>
        </Field>
      ) : (
        <Field
          label={by === 'number' ? 'ABHA number (14 digits)' : by === 'address' ? 'ABHA address' : 'Mobile number (10 digits)'}
          htmlFor="identifier" error={error ?? undefined}
        >
          <Input
            id="identifier" value={identifier} inputMode={by === 'mobile' || by === 'mobileLogin' ? 'numeric' : undefined}
            placeholder={by === 'number' ? '00-0000-0000-0000' : by === 'address' ? 'name@sbx' : '9000000001'}
            onChange={(e) => {
              setIdentifier(e.target.value);
              setAddressMethods(null);
              setNotFound(false);
            }}
          />
        </Field>
      )}
      {notFound && (by === 'mobile' || by === 'mobileLogin') ? (
        <Button variant="secondary" onClick={() => onCreate('')}>Create ABHA</Button>
      ) : null}
      {methods.length ? (
        <Field label="Authentication method" htmlFor="method">
          <Select id="method" value={method} onChange={(e) => setMethod(e.target.value)}>
            {methods.map((m) => (
              <option key={m} value={m}>{METHOD_LABELS[m]}</option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Button
        type="submit" loading={start.isPending || search.isPending}
        disabled={(by === 'aadhaar' ? !aadhaar : !identifier) || (by === 'address' && addressMethods?.length === 0)}
      >
        {by === 'address' && !addressMethods ? 'Check address' : by === 'mobile' ? 'Find ABHA' : 'Send OTP'}
      </Button>
    </form>
  );
}

export function AbhaDesk({ facilities, workerName, presetPatientId, canRegister }: {
  facilities: FacilityOption[];
  workerName: string;
  presetPatientId?: string;
  canRegister: boolean;
}) {
  const [tab, setTab] = useState<Tab>('verify');
  const [carried, setCarried] = useState('');
  const [facilityId, setFacilityId] = useState(facilities[0]?.id ?? '');
  const status = useQuery({
    queryKey: ['abha-config'],
    queryFn: () => apiRequest<{ simulated: boolean; disabledReason: string | null }>('abdm/scan-share/config'),
  });

  return (
    <div>
      <PageHeader title="ABHA" description={presetPatientId ? 'Verify or create an ABHA and link it to the selected patient.' : 'Verify or create an ABHA during registration.'} />
      {status.data?.simulated ? (
        <p role="status" className="mb-4 rounded-lg bg-warning-soft p-3 text-sm">
          <strong>Simulation mode.</strong> Nothing is sent to ABDM and no real ABHA is created or verified. OTP: 123456.
        </p>
      ) : null}
      {status.data?.disabledReason ? (
        <p role="alert" className="mb-4 rounded-lg bg-danger-soft p-3 text-sm">ABDM is not available: {status.data.disabledReason}</p>
      ) : null}
      {!facilities.length ? (
        <Card><EmptyState title="No facility assigned" description="Ask your administrator to assign you to a facility." /></Card>
      ) : (
        <Card className="max-w-3xl p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div role="tablist" className="flex gap-2">
              <Button role="tab" aria-selected={tab === 'verify'} variant={tab === 'verify' ? 'primary' : 'secondary'} onClick={() => { setCarried(''); setTab('verify'); }}>Existing ABHA</Button>
              <Button role="tab" aria-selected={tab === 'create'} variant={tab === 'create' ? 'primary' : 'secondary'} onClick={() => { setCarried(''); setTab('create'); }}>Create ABHA</Button>
            </div>
            {facilities.length > 1 ? (
              <Select aria-label="Facility" className="max-w-xs" value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
                {facilities.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </Select>
            ) : null}
          </div>
          <Flow
            key={`${tab}:${facilityId}`} tab={tab} facilityId={facilityId} workerName={workerName}
            presetPatientId={presetPatientId} canRegister={canRegister} initialAadhaar={carried}
            onCreate={(aadhaar) => {
              setCarried(aadhaar);
              setTab('create');
            }}
          />
          {!presetPatientId ? (
            <p className="mt-5 border-t border-line pt-3 text-xs text-muted">
              No ABHA? Register the patient normally from the Patients screen.
            </p>
          ) : null}
        </Card>
      )}
    </div>
  );
}
