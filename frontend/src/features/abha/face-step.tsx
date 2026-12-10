'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Skeleton } from '@/components/ui/states';
import { abhaCreateApi } from '@/api/abha-create';
import type { ApiError } from '@/lib/client-api';
import type { AbhaSession } from './types';

/**
 * Creation by face authentication. The QR code carries the patient health record app address with the transaction id; the
 * patient scans it in the ABHA app (logged out) and captures their face on their own phone. This screen polls for the result
 * every five seconds and goes on to the communication mobile only when ABDM says the authentication is complete.
 */
export function FaceStep({ session, aadhaar, onCreated, onCancel, onRetry, retrying = false }: {
  session: AbhaSession;
  aadhaar: string;
  onCreated: (s: AbhaSession) => void;
  onCancel: () => void;
  /** A new QR code on the same consent and Aadhaar number. */
  onRetry: () => void;
  retrying?: boolean;
}) {
  const [qr, setQr] = useState<string | null>(null);
  const [mobile, setMobile] = useState('');
  const [error, setError] = useState<string | null>(null);
  // ABDM refused the creation itself: the session is closed on the server, so only a new QR code can go on.
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    let live = true;
    if (session.faceAuthQrUrl) void QRCode.toDataURL(session.faceAuthQrUrl, { width: 240, margin: 2 }).then((d) => live && setQr(d));
    return () => {
      live = false;
    };
  }, [session.faceAuthQrUrl]);

  const status = useQuery({
    queryKey: ['face-status', session.id],
    queryFn: () => abhaCreateApi.faceStatus(session.id),
    refetchInterval: (q) => (q.state.data?.status === 'COMPLETE' || q.state.data?.status === 'FAILED' ? false : 5000),
    retry: false,
  });
  const complete = useMutation({
    mutationFn: () => abhaCreateApi.completeFace(session.id, aadhaar, mobile),
    onSuccess: onCreated,
    onError: (e: ApiError) => {
      setError(e.message);
      setClosed(e.status !== 400);
    },
  });

  const state = status.data?.status;
  const retry = <Button size="sm" loading={retrying} onClick={onRetry}>Generate a new QR code</Button>;
  return (
    <div className="space-y-4">
      {/* CRT_ABHA_105_FA to 107_FA: the QR code, and what the patient does with it on their own phone. */}
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
        <li>Open the ABHA app on the patient&apos;s phone. Make sure it is logged out.</li>
        <li>On the landing page, tap the scanner icon at the top left and scan this QR code.</li>
        <li>
          The ABHA app opens the ABHA Face RD app to capture the face. If it is not installed, the app sends the patient to the Play Store
          or App Store; after installing it, scan this QR code again.
        </li>
        <li>This screen moves on by itself when the face authentication is complete.</li>
      </ol>
      {state !== 'COMPLETE' && state !== 'FAILED' ? (
        <div className="flex flex-col items-start gap-2">
          {qr ? (
            // eslint-disable-next-line @next/next/no-img-element -- a generated data URL, nothing to optimise
            <img src={qr} alt="Face authentication QR code" width={240} height={240} />
          ) : <Skeleton className="h-[240px] w-[240px]" />}
          <p role="status" className="text-sm">{status.data?.message ?? 'Waiting for the face authentication…'}</p>
        </div>
      ) : null}
      {status.isError ? (
        <div role="alert" className="space-y-2 text-sm text-danger">
          <p>{(status.error as Error).message}</p>
          {/* e.g. ABDM-1017, the transaction expired: a new QR code on the same consent and Aadhaar number. */}
          {retry}
        </div>
      ) : null}
      {state === 'FAILED' ? (
        <div role="alert" className="space-y-2 rounded-lg border border-danger bg-danger-soft p-3 text-sm">
          <p className="font-medium">Face authentication failed.</p>
          {/* CRT_ABHA_109_FA: the PID error code and message as the API returned them. */}
          {status.data?.errorCode ? <p>Error code: <strong>{status.data.errorCode}</strong></p> : null}
          <p>{status.data?.message ?? 'ABDM did not return a reason.'}</p>
          <p>The ABHA was not created. Generate a new QR code and ask the patient to try again.</p>
          {retry}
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
          {closed ? (
            <div className="space-y-2 text-sm">
              <p>The ABHA was not created. Generate a new QR code and ask the patient to authenticate again.</p>
              {retry}
            </div>
          ) : (
            <Button type="submit" loading={complete.isPending} disabled={!/^[6-9]\d{9}$/.test(mobile)}>Create ABHA number</Button>
          )}
        </form>
      ) : null}
      <Button variant="ghost" onClick={onCancel}>Start again</Button>
    </div>
  );
}
