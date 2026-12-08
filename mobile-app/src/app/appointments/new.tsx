import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ApiError, apiFetch } from '../../api/client';
import { Button } from '../../components/Button';
import { Empty, ErrorBanner, Heading, Loading, Muted, Screen } from '../../components/Screen';
import { useAuth } from '../../features/auth/AuthContext';
import { formatTime, localDate, newIdempotencyKey, nextDays, weekdayLabel } from '../../features/appointments/time';
import { colors, radius, spacing } from '../../theme/tokens';

interface Slot {
  startsAt: string;
  endsAt: string;
  available: boolean;
}

function Chip({ label, selected, disabled, onPress }: { label: string; selected?: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected: !!selected, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingVertical: spacing.sm,
        paddingHorizontal: spacing.md,
        minHeight: 44,
        justifyContent: 'center',
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: selected ? colors.primary : colors.border,
        backgroundColor: selected ? colors.primary : colors.surface,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text style={{ color: selected ? colors.primaryText : colors.text }}>{label}</Text>
    </Pressable>
  );
}

export default function BookAppointment() {
  const { patientId } = useLocalSearchParams<{ patientId: string }>();
  const { facility } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const tz = facility?.timezone ?? 'Asia/Kolkata';

  const days = useMemo(() => nextDays(localDate(new Date(), tz), 7), [tz]);
  const [doctorId, setDoctorId] = useState<string | null>(null);
  const [date, setDate] = useState(days[0]);
  const [slot, setSlot] = useState<string | null>(null);
  const [reasonNote] = useState<string | undefined>(undefined);
  // Stable across retries of the same attempt; reset whenever the chosen slot changes.
  const idemKey = useRef<{ slot: string | null; key: string }>({ slot: null, key: newIdempotencyKey() });

  const doctors = useQuery({
    queryKey: ['doctors', facility?.id],
    enabled: !!facility,
    queryFn: ({ signal }) => apiFetch<{ items: { id: string; fullName: string }[] }>(`/api/v1/doctors?facilityId=${facility!.id}`, { signal }),
  });

  const availability = useQuery({
    queryKey: ['availability', doctorId, facility?.id, date],
    enabled: !!doctorId && !!facility,
    queryFn: ({ signal }) =>
      apiFetch<{ slots: Slot[] }>(`/api/v1/doctors/${doctorId}/availability?facilityId=${facility!.id}&date=${date}`, { signal }),
  });

  const book = useMutation({
    mutationFn: () => {
      if (idemKey.current.slot !== slot) idemKey.current = { slot, key: newIdempotencyKey() };
      return apiFetch<{ id: string }>('/api/v1/appointments', {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey.current.key },
        body: { patientId, doctorId, facilityId: facility!.id, startsAt: slot, reason: reasonNote },
      });
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['appointments'] }),
        qc.invalidateQueries({ queryKey: ['patient-appointments', patientId] }),
        qc.invalidateQueries({ queryKey: ['availability'] }),
      ]);
      router.back();
    },
    onError: () => {
      // The slot may have just been taken; refresh so the user sees the truth.
      setSlot(null);
      void qc.invalidateQueries({ queryKey: ['availability'] });
    },
  });

  if (!facility) return <Screen><Empty>Select a facility first.</Empty></Screen>;

  return (
    <Screen>
      <Heading>Doctor</Heading>
      {doctors.isPending ? <Loading /> : null}
      {doctors.isError ? <ErrorBanner message={doctors.error.message} onRetry={() => doctors.refetch()} /> : null}
      {doctors.data?.items.length === 0 ? <Empty>No doctors are assigned to this facility.</Empty> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {doctors.data?.items.map((d) => (
          <Chip key={d.id} label={d.fullName} selected={doctorId === d.id} onPress={() => { setDoctorId(d.id); setSlot(null); }} />
        ))}
      </View>

      <Heading>Day</Heading>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {days.map((d) => (
          <Chip key={d} label={weekdayLabel(d)} selected={date === d} onPress={() => { setDate(d); setSlot(null); }} />
        ))}
      </View>

      {doctorId ? (
        <>
          <Heading>Time</Heading>
          {availability.isPending ? <Loading label="Loading slots" /> : null}
          {availability.isError ? <ErrorBanner message={availability.error.message} onRetry={() => availability.refetch()} /> : null}
          {availability.data && availability.data.slots.length === 0 ? <Empty>The doctor has no schedule on this day.</Empty> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {availability.data?.slots.map((s) => (
              <Chip
                key={s.startsAt}
                label={formatTime(s.startsAt, tz)}
                selected={slot === s.startsAt}
                disabled={!s.available}
                onPress={() => setSlot(s.startsAt)}
              />
            ))}
          </View>
          <Muted>Greyed-out times are taken or already past.</Muted>
        </>
      ) : null}

      {book.isError ? (
        <ErrorBanner message={book.error instanceof ApiError ? book.error.message : 'Booking failed'} />
      ) : null}
      <Button label="Confirm booking" disabled={!doctorId || !slot} loading={book.isPending} onPress={() => book.mutate()} />
    </Screen>
  );
}
