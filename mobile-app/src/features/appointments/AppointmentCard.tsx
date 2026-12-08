import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { apiFetch } from '../../api/client';
import { Button } from '../../components/Button';
import { Card, ErrorBanner, Muted } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { colors, spacing, typography } from '../../theme/tokens';
import { useAuth } from '../auth/AuthContext';
import { formatTime } from './time';

export interface Appointment {
  id: string;
  startsAt: string;
  status: 'BOOKED' | 'CHECKED_IN' | 'IN_CONSULTATION' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  tokenNumber: number | null;
  doctorId: string;
  patient: { id: string; uhid: string; fullName: string };
  doctor: { id: string; fullName: string };
}

const STATUS_LABEL: Record<Appointment['status'], string> = {
  BOOKED: 'Booked',
  CHECKED_IN: 'Waiting',
  IN_CONSULTATION: 'In consultation',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  NO_SHOW: 'No-show',
};

export function AppointmentCard({ appt, timeZone }: { appt: Appointment; timeZone: string }) {
  const { me, can } = useAuth();
  const qc = useQueryClient();
  const router = useRouter();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');

  const act = useMutation({
    mutationFn: (a: { action: 'check-in' | 'cancel' | 'no-show'; body?: object }) =>
      apiFetch(`/api/v1/appointments/${appt.id}/${a.action}`, { method: 'POST', body: a.body ?? {} }),
    onSuccess: async () => {
      setCancelling(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['appointments'] }),
        qc.invalidateQueries({ queryKey: ['queue'] }),
      ]);
    },
    // Whatever the server said, show current truth next.
    onError: () => void qc.invalidateQueries({ queryKey: ['appointments'] }),
  });

  const confirm = (title: string, message: string, onYes: () => void) =>
    Alert.alert(title, message, [{ text: 'Back', style: 'cancel' }, { text: 'Confirm', style: 'destructive', onPress: onYes }]);

  const manage = can('appointment:manage');
  const isMyPatient = me?.id === appt.doctorId;
  const live = appt.status === 'CHECKED_IN' || appt.status === 'IN_CONSULTATION' || appt.status === 'COMPLETED';

  // Doctors start (or resume) the encounter; nurses open it once it exists.
  const openRecord = useMutation({
    mutationFn: async () => {
      if (can('encounter:manage') && isMyPatient && appt.status !== 'COMPLETED') {
        try {
          return await apiFetch<{ id: string }>('/api/v1/encounters', { method: 'POST', body: { appointmentId: appt.id } });
        } catch (e) {
          // 409 means it already exists; fall through and look it up.
          if ((e as { status?: number }).status !== 409) throw e;
        }
      }
      return apiFetch<{ id: string }>(`/api/v1/encounters/by-appointment/${appt.id}`);
    },
    onSuccess: async (encounter) => {
      await qc.invalidateQueries({ queryKey: ['appointments'] });
      await qc.invalidateQueries({ queryKey: ['queue'] });
      router.push({ pathname: '/encounters/[id]', params: { id: encounter.id } });
    },
  });

  return (
    <Card>
      <Text style={{ ...typography.heading, color: colors.text }}>
        {formatTime(appt.startsAt, timeZone)} · {appt.patient.fullName}
      </Text>
      <Muted>
        {appt.patient.uhid} · {appt.doctor.fullName} · {STATUS_LABEL[appt.status]}
        {appt.tokenNumber ? ` · Token ${appt.tokenNumber}` : ''}
      </Muted>

      {act.isError ? <ErrorBanner message={act.error.message} /> : null}

      <View style={{ gap: spacing.sm }}>
        {appt.status === 'BOOKED' && manage ? (
          <Button label="Check in" loading={act.isPending} onPress={() => act.mutate({ action: 'check-in' })} />
        ) : null}
        {live && can('clinical:read') ? (
          <Button
            label={isMyPatient && can('encounter:manage') && appt.status !== 'COMPLETED' ? 'Open consultation' : 'Open record'}
            loading={openRecord.isPending}
            onPress={() => openRecord.mutate()}
          />
        ) : null}
        {openRecord.isError ? (
          <ErrorBanner
            message={(openRecord.error as { status?: number }).status === 404 ? 'The consultation has not started yet.' : openRecord.error.message}
          />
        ) : null}
        {appt.status === 'BOOKED' && manage ? (
          <Button
            label="Mark no-show"
            variant="secondary"
            disabled={act.isPending}
            onPress={() => confirm('Mark as no-show?', `${appt.patient.fullName} did not attend.`, () => act.mutate({ action: 'no-show' }))}
          />
        ) : null}
        {(appt.status === 'BOOKED' || appt.status === 'CHECKED_IN') && manage && !cancelling ? (
          <Button label="Cancel appointment" variant="danger" disabled={act.isPending} onPress={() => setCancelling(true)} />
        ) : null}
      </View>

      {cancelling ? (
        <View style={{ gap: spacing.sm }}>
          <TextField label="Reason for cancellation" value={reason} onChangeText={setReason} />
          <Button
            label="Confirm cancellation"
            variant="danger"
            disabled={reason.trim().length < 3}
            loading={act.isPending}
            onPress={() => act.mutate({ action: 'cancel', body: { reason: reason.trim() } })}
          />
          <Button label="Keep appointment" variant="secondary" onPress={() => setCancelling(false)} />
        </View>
      ) : null}
    </Card>
  );
}
