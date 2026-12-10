'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Skeleton } from '@/components/ui/states';
import { apiRequest, type ApiError } from '@/lib/client-api';
import type { AbhaSession } from './types';

type FaceStatus = { status: 'PENDING' | 'VERIFIED' | 'FAILED' | 'COMPLETE'; message: string | null };

/**
 * Creation by face authentication. The QR code carries the patient health record app address with the transaction id; the
 * patient scans it in the ABHA app (logged out) and captures their face on their own phone. This screen polls for the result
 * every five seconds and goes on to the communication mobile only when ABDM says the authentication is complete.
 */
export function FaceStep({ session, aadhaar, onCreated, onCancel }: {
  session: AbhaSession;
  aadhaar: string;
  onCreated: (s: AbhaSession) => void;
  onCancel: () => void;
}) {
  const [qr, setQr] = useState<string | null>(null);
  const [mobile, setMobile] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    if (session.faceAuthQrUrl) void QRCode.toDataURL(session.faceAuthQrUrl, { width: 240, margin: 2 }).then((d) => live && setQr(d));
    return () => {
      live = false;
    };
  }, [session.faceAuthQrUrl]);

  const status = useQuery({
    queryKey: ['face-status', session.id],
    queryFn: () => apiRequest<FaceStatus>(`abdm/enrol/${session.id}/face/status`),
    refetchInterval: (q) => (q.state.data?.status === 'COMPLETE' || q.state.data?.status === 'FAILED' ? false : 5000),
    retry: false,
  });
  const complete = useMutation({
    mutationFn: () => apiRequest<AbhaSession>(`abdm/enrol/${session.id}/face/complete`, { method: 'POST', body: { aadhaar, mobile } }),
    onSuccess: onCreated,
    onError: (e: ApiError) => setError(e.message),
  });

  const state = status.data?.status;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Ask the patient to open the ABHA app while logged out, tap the scanner on the landing page and scan this QR code. Their face is captured
        in the ABHA Face RD app on their own phone.
      </p>
      {state !== 'COMPLETE' && state !== 'FAILED' ? (
        <div className="flex flex-col items-start gap-2">
          {qr ? (
            // eslint-disable-next-line @next/next/no-img-element -- a generated data URL, nothing to optimise
            <img src={qr} alt="Face authentication QR code" width={240} height={240} />
          ) : <Skeleton className="h-[240px] w-[240px]" />}
          <p role="status" className="text-sm">{status.data?.message ?? 'Waiting for the face authentication…'}</p>
        </div>
      ) : null}
      {status.isError ? <p role="alert" className="text-sm text-danger">{(status.error as Error).message}</p> : null}
      {state === 'FAILED' ? (
        <div role="alert" className="space-y-2 rounded-lg border border-danger bg-danger-soft p-3 text-sm">
          <p className="font-medium">Face authentication failed.</p>
          <p>{status.data?.message ?? 'ABDM did not return a reason.'}</p>
          <p>Start again to generate a new QR code.</p>
        </div>
      ) : null}
      {state === 'COMPLETE' ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            if (!/^[6-9]\d{9}$/.test(mobile)) return setError('Please enter a valid mobile number.');
            complete.mutate();
          }}
        >
          <p role="status" className="text-sm font-medium text-success">Face authentication completed.</p>
          <Field
            label="Communication mobile (10 digits)" htmlFor="faceMobile" error={error ?? undefined}
            hint="It is verified by an OTP in the next step."
          >
            <Input id="faceMobile" inputMode="numeric" maxLength={10} value={mobile} onChange={(e) => setMobile(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Button type="submit" loading={complete.isPending} disabled={!/^[6-9]\d{9}$/.test(mobile)}>Create ABHA number</Button>
        </form>
      ) : null}
      <Button variant="ghost" onClick={onCancel}>Start again</Button>
    </div>
  );
}
