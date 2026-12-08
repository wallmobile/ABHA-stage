'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, PageHeader } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/form';
import { EmptyState } from '@/components/ui/states';
import { ApiError, apiRequest } from '@/lib/client-api';
import type { FacilityOption } from '@/lib/hooks';
import { AbhaResult } from './abha-result';
import { ConsentForm, EMPTY_CONSENT, type ConsentState } from './consent';
import { OtpStep } from './otp-step';
import type { AbhaSession } from './types';

type Tab = 'verify' | 'create';

const METHOD_LABELS: Record<string, string> = {
  ABHA_OTP: 'OTP to ABHA-linked mobile',
  AADHAAR_OTP: 'OTP to Aadhaar-linked mobile',
  ADDRESS_MOBILE_OTP: 'OTP to ABHA-linked mobile',
  ADDRESS_AADHAAR_OTP: 'OTP to Aadhaar-linked mobile',
};

function Flow({ tab, facilityId, workerName, presetPatientId, canRegister }: {
  tab: Tab;
  facilityId: string;
  workerName: string;
  presetPatientId?: string;
  canRegister: boolean;
}) {
  const [session, setSession] = useState<AbhaSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Aadhaar is held only in this component's memory (needed to resend) and cleared as soon as it is used.
  const [aadhaar, setAadhaar] = useState('');
  const [showAadhaar, setShowAadhaar] = useState(false);
  const [consent, setConsent] = useState<ConsentState>(EMPTY_CONSENT);
  const [patientName, setPatientName] = useState('');
  const [mobile, setMobile] = useState('');
  const [by, setBy] = useState<'number' | 'address'>('number');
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
  };

  const onError = (e: ApiError) => {
    setError(e.message);
    // Refresh so an expired or failed session is shown as such.
    if (session) void apiRequest<AbhaSession>(`abdm/sessions/${session.id}`).then(setSession).catch(() => undefined);
  };
  const onSession = (s: AbhaSession) => {
    setError(null);
    setSession(s);
    if (s.status === 'VERIFIED') setAadhaar('');
  };

  const start = useMutation({
    mutationFn: () =>
      tab === 'create'
        ? apiRequest<AbhaSession>('abdm/enrol/otp', {
            method: 'POST',
            body: { facilityId, aadhaar, consent: { ...consent, beneficiaryName: patientName || undefined } },
          })
        : apiRequest<AbhaSession>('abdm/verify/otp', {
            method: 'POST',
            body: by === 'number' ? { facilityId, method, abhaNumber: identifier } : { facilityId, method, abhaAddress: identifier },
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
  const verify = useMutation({
    mutationFn: (otp: string) =>
      tab === 'create'
        ? apiRequest<AbhaSession>(`abdm/enrol/${session!.id}/verify`, { method: 'POST', body: { otp, mobile } })
        : apiRequest<AbhaSession>(`abdm/verify/${session!.id}/confirm`, { method: 'POST', body: { otp } }),
    onSuccess: onSession,
    onError,
  });
  const resend = useMutation({
    mutationFn: () =>
      tab === 'create'
        ? apiRequest<AbhaSession>(`abdm/enrol/${session!.id}/resend`, { method: 'POST', body: { aadhaar } })
        : apiRequest<AbhaSession>(`abdm/verify/${session!.id}/resend`, { method: 'POST' }),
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
        <Button onClick={reset}>Start again</Button>
      </div>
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
    const aadhaarError = aadhaar && !/^\d{12}$/.test(aadhaar) && aadhaar.length >= 12 ? 'Aadhaar Number is not valid' : undefined;
    return (
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!/^\d{12}$/.test(aadhaar)) return setError('Aadhaar Number is not valid');
          start.mutate();
        }}
      >
        <p className="text-sm text-muted">Method: Aadhaar OTP. Biometric, face and driving licence enrolment are not available.</p>
        <Field label="Patient name (for the consent statement)" htmlFor="benName">
          <Input id="benName" value={patientName} onChange={(e) => setPatientName(e.target.value)} />
        </Field>
        <ConsentForm value={consent} onChange={setConsent} workerName={workerName} beneficiaryName={patientName} />
        <Field label="Aadhaar number" htmlFor="aadhaar" error={error ?? aadhaarError} hint="Sent encrypted to ABDM. It is not stored.">
          <div className="flex gap-2">
            <Input
              id="aadhaar" type={showAadhaar ? 'text' : 'password'} inputMode="numeric" autoComplete="off" value={aadhaar}
              disabled={!agreed} onChange={(e) => setAadhaar(e.target.value)}
            />
            <Button variant="secondary" onClick={() => setShowAadhaar((v) => !v)}>{showAadhaar ? 'Hide' : 'Show'}</Button>
          </div>
        </Field>
        <Button type="submit" loading={start.isPending} disabled={!agreed || !aadhaar}>I agree, send OTP</Button>
      </form>
    );
  }

  const methods = by === 'number' ? ['ABHA_OTP', 'AADHAAR_OTP'] : (addressMethods ?? []);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (by === 'address' && !addressMethods) search.mutate();
        else start.mutate();
      }}
    >
      <Field label="Identify by" htmlFor="by">
        <Select
          id="by" value={by}
          onChange={(e) => {
            const next = e.target.value as 'number' | 'address';
            setBy(next);
            setIdentifier('');
            setAddressMethods(null);
            setError(null);
            setMethod(next === 'number' ? 'ABHA_OTP' : '');
          }}
        >
          <option value="number">ABHA number</option>
          <option value="address">ABHA address</option>
        </Select>
      </Field>
      <Field label={by === 'number' ? 'ABHA number (14 digits)' : 'ABHA address'} htmlFor="identifier" error={error ?? undefined}>
        <Input
          id="identifier" value={identifier} placeholder={by === 'number' ? '00-0000-0000-0000' : 'name@sbx'}
          onChange={(e) => {
            setIdentifier(e.target.value);
            setAddressMethods(null);
          }}
        />
      </Field>
      {methods.length ? (
        <Field label="Authentication method" htmlFor="method">
          <Select id="method" value={method} onChange={(e) => setMethod(e.target.value)}>
            {methods.map((m) => (
              <option key={m} value={m}>{METHOD_LABELS[m]}</option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Button type="submit" loading={start.isPending || search.isPending} disabled={!identifier || (by === 'address' && addressMethods?.length === 0)}>
        {by === 'address' && !addressMethods ? 'Check address' : 'Send OTP'}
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
              <Button role="tab" aria-selected={tab === 'verify'} variant={tab === 'verify' ? 'primary' : 'secondary'} onClick={() => setTab('verify')}>Existing ABHA</Button>
              <Button role="tab" aria-selected={tab === 'create'} variant={tab === 'create' ? 'primary' : 'secondary'} onClick={() => setTab('create')}>Create ABHA</Button>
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
            presetPatientId={presetPatientId} canRegister={canRegister}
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
