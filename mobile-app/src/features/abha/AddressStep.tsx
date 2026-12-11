import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ApiError } from '../../api/client';
import { Button } from '../../components/Button';
import { Card, ErrorBanner, Heading, Loading, Muted } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { colors, radius, spacing } from '../../theme/tokens';
import { abhaApi } from './api';
import { abhaAddressRules, addressLocalPart } from './rules';
import type { AbhaSession } from './types';

/** Choose an ABHA address after the ABHA exists. The rules are shown as they are met, and the server checks them again (CRT_ABHA_112). */
export function AddressStep({ session, onCreated, onCancel }: {
  session: AbhaSession;
  onCreated: (s: AbhaSession) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState('');
  // An address already in use gets one message and two choices.
  const [taken, setTaken] = useState(false);
  const current = session.profile?.abhaAddress ?? null;

  const list = useQuery({ queryKey: ['abha-address-suggestions', session.id], queryFn: () => abhaApi.suggestions(session.id), staleTime: Infinity });
  const suffix = list.data?.suffix ?? 'sbx';
  const rules = abhaAddressRules(value, suffix);

  const create = useMutation({
    mutationFn: () => abhaApi.createAddress(session.id, value),
    onSuccess: onCreated,
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'ABHA_ADDRESS_EXISTS') setTaken(true);
    },
  });
  const otherError = create.isError && !(create.error instanceof ApiError && create.error.code === 'ABHA_ADDRESS_EXISTS');

  return (
    <>
      <Heading>Choose an ABHA address</Heading>
      {list.isPending ? <Loading label="Loading suggestions" /> : null}
      {list.isError ? <ErrorBanner message={list.error.message} onRetry={() => void list.refetch()} /> : null}
      {list.data ? (
        list.data.suggestions.length ? (
          <View style={{ gap: spacing.sm }}>
            <Muted>Suggested by ABDM, pick one or enter your own:</Muted>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {list.data.suggestions.map((s) => (
                <Pressable
                  key={s}
                  accessibilityRole="button"
                  onPress={() => {
                    setTaken(false);
                    setValue(addressLocalPart(s));
                  }}
                  style={{ paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.primary }}
                >
                  <Text style={{ color: colors.primary }}>{s}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : (
          <Muted>ABDM returned no suggestions. Enter an ABHA address of your own.</Muted>
        )
      ) : null}

      <TextField
        label={`ABHA address (without @${suffix})`}
        value={value}
        onChangeText={(t) => {
          setTaken(false);
          setValue(t.trim().toLowerCase());
        }}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <View accessibilityLabel="ABHA address rules" style={{ gap: 2 }}>
        {rules.map(({ text, ok }) => (
          <Text key={text} style={{ fontSize: 13, color: ok ? colors.success : colors.danger }}>
            {ok ? '✓' : '✗'} {text}
          </Text>
        ))}
      </View>

      {otherError ? <ErrorBanner message={create.error!.message} /> : null}
      <Button label="Create address" disabled={!rules.every((r) => r.ok)} loading={create.isPending} onPress={() => create.mutate()} />

      {taken ? (
        <Card>
          <Text accessibilityRole="alert" style={{ fontWeight: '600', color: colors.warning }}>
            ABHA address already exists.
          </Text>
          <Button
            label={current ? `Proceed with the existing ABHA address (${current})` : 'Proceed with the existing ABHA address'}
            variant="secondary"
            onPress={onCancel}
          />
          <Button
            label="Create a new ABHA address"
            variant="secondary"
            onPress={() => {
              setTaken(false);
              setValue('');
            }}
          />
        </Card>
      ) : null}
      <Button label="Keep the current address" variant="secondary" onPress={onCancel} />
    </>
  );
}
