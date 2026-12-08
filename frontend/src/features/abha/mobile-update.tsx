'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { apiRequest } from '@/lib/client-api';
import type { AbhaSession } from './types';

const tenDigits = (v: string) => {
  const d = v.replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
};

/** Whether the mobile shown on the ABHA (full or masked) is a different number from the hospital record's. */
function differs(abhaMobile: string | null, record: string) {
  if (!abhaMobile) return true;
  if (!abhaMobile.includes('*')) return tenDigits(abhaMobile) !== record;
  const tail = /\d{2,}$/.exec(abhaMobile)?.[0];
  return !tail || !record.endsWith(tail);
}

type Sent = { mobile: string; resendsLeft: number; resendAvailableAt: string };
type Result = AbhaSession & { mobileUpdate: { message: string | null; confirmedOnProfile: boolean } };

/**
 * VRFY_ABHA_101/201: when the hospital record holds a different mobile from the ABHA, offer (Yes / No) to update the
 * mobile on the ABHA. Yes proves the new number by OTP; the ABHA is shown as updated only after ABDM confirms it.
 */
export function MobileUpdateOffer({ session, recordPhone, onUpdated }: {
  session: AbhaSession;
  recordPhone: string | null | undefined;
  onUpdated: (s: AbhaSession) => void;
}) {
  const [stage, setStage] = useState<'ask' | 'no' | 'otp'>('ask');
  const [sent, setSent] = useState<Sent | null>(null);
  const [otp, setOtp] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const record = recordPhone ? tenDigits(recordPhone) : null;
  const abhaMobile = session.profile?.mobile ?? session.profile?.mobileShown ?? null;

  const send = useMutation({
    mutationFn: () => apiRequest<Omit<Sent, 'mobile'> & { message: string }>(`abdm/sessions/${session.id}/mobile-update/otp`, {
      method: 'POST', body: { mobile: record },
    }),
    onSuccess: (r) => {
      setError(null);
      setStage('otp');
      setSent({ mobile: record!, resendsLeft: r.resendsLeft, resendAvailableAt: r.resendAvailableAt });
    },
    onError: (e: Error) => setError(e.message),
  });
  const confirm = useMutation({
    mutationFn: () => apiRequest<Result>(`abdm/sessions/${session.id}/mobile-update/verify`, {
      method: 'POST', body: { mobile: sent!.mobile, otp },
    }),
    onSuccess: (r) => {
      setDone(r);
      onUpdated(r);
    },
    onError: (e: Error) => setError(e.message),
  });

  if (done) {
    const shown = done.profile?.mobileShown ?? done.profile?.mobile ?? 'not shown';
    return done.mobileUpdate.confirmedOnProfile ? (
      <p role="status" className="rounded-lg bg-success-soft p-3 text-sm">
        ABHA mobile updated. The ABHA profile now shows {shown}.
      </p>
    ) : (
      <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm">
        ABDM accepted the OTP ({done.mobileUpdate.message ?? 'success'}), but the ABHA profile still shows {shown}. Check again later.
      </p>
    );
  }
  if (!record || !/^[6-9]\d{9}$/.test(record) || !differs(abhaMobile, record) || stage === 'no') return null;

  if (!session.canUpdateMobile) {
    return (
      <p className="rounded-lg border border-line p-3 text-sm text-muted">
        The hospital record mobile ({record}) differs from the ABHA mobile ({abhaMobile ?? 'none'}).{' '}
        {session.method.startsWith('ADDRESS_')
          ? 'To update the ABHA mobile, verify this ABHA by its ABHA number.'
          : 'The ABHA login has expired; verify the ABHA again to update its mobile.'}
      </p>
    );
  }

  const wait = sent ? Math.max(0, Math.ceil((new Date(sent.resendAvailableAt).getTime() - now) / 1000)) : 0;
  return (
    <section className="space-y-3 rounded-lg border border-line p-4 text-sm">
      <p>
        The hospital record has mobile <strong>{record}</strong>, but the ABHA has <strong>{abhaMobile ?? 'no mobile'}</strong>.
        Update the mobile on the ABHA profile?
      </p>
      {stage === 'ask' ? (
        <div className="flex gap-2">
          <Button size="sm" loading={send.isPending} onClick={() => send.mutate()}>Yes, update ABHA</Button>
          <Button size="sm" variant="secondary" onClick={() => setStage('no')}>No</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <Field label={`OTP sent to ${record}`} htmlFor="updOtp">
            <Input id="updOtp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Button size="sm" loading={confirm.isPending} disabled={otp.length !== 6} onClick={() => confirm.mutate()}>Verify and update</Button>
          <Button size="sm" variant="secondary" loading={send.isPending} disabled={wait > 0} onClick={() => send.mutate()}>
            {wait > 0 ? `Resend OTP in ${wait}s` : 'Resend OTP'}
          </Button>
          {sent ? <span className="pb-2 text-xs text-muted">{sent.resendsLeft} resend(s) left</span> : null}
        </div>
      )}
      {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
    </section>
  );
}

/** After linking, compares the linked patient's record mobile with the ABHA. */
export function LinkedMobileOffer({ session, patientId, onUpdated }: {
  session: AbhaSession;
  patientId: string;
  onUpdated: (s: AbhaSession) => void;
}) {
  const q = useQuery({ queryKey: ['patient', patientId], queryFn: () => apiRequest<{ phone: string }>(`patients/${patientId}`) });
  return q.data ? <MobileUpdateOffer session={session} recordPhone={q.data.phone} onUpdated={onUpdated} /> : null;
}
