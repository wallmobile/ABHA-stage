import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { useState } from 'react';
import { Splash } from '../components/Splash';
import { WebShell } from '../components/web/WebShell';
import { useWideWeb } from '../components/web/useWideWeb';
import { AuthProvider, useAuth } from '../features/auth/AuthContext';

function Routes() {
  const { status } = useAuth();
  const wide = useWideWeb();
  if (status === 'loading') return <Splash />;
  return (
    <WebShell>
    <Stack screenOptions={{ contentStyle: wide ? { backgroundColor: '#F2F6FC' } : undefined }}>
      <Stack.Protected guard={status === 'signedIn'}>
        <Stack.Screen name="index" options={{ title: 'Hospital Platform', headerShown: !wide }} />
        <Stack.Screen name="patients/index" options={{ title: 'Patients' }} />
        <Stack.Screen name="patients/new" options={{ title: 'Register patient' }} />
        <Stack.Screen name="patients/[id]" options={{ title: 'Patient' }} />
        <Stack.Screen name="appointments/index" options={{ title: 'Appointments' }} />
        <Stack.Screen name="appointments/new" options={{ title: 'Book appointment' }} />
        <Stack.Screen name="abha/create" options={{ title: "Create ABHA" }} />
        <Stack.Screen name="queue" options={{ title: 'OPD queue' }} />
        <Stack.Screen name="encounters/[id]" options={{ title: 'Consultation' }} />
        <Stack.Screen name="lab/index" options={{ title: 'Laboratory' }} />
        <Stack.Screen name="pharmacy/index" options={{ title: 'Pharmacy' }} />
        <Stack.Screen name="pharmacy/dispense/[id]" options={{ title: 'Dispense' }} />
        <Stack.Screen name="billing/index" options={{ title: 'Billing' }} />
        <Stack.Screen name="billing/new" options={{ title: 'New invoice' }} />
        <Stack.Screen name="billing/[id]" options={{ title: 'Invoice' }} />
      </Stack.Protected>
      <Stack.Protected guard={status === 'signedOut'}>
        <Stack.Screen name="login" options={{ headerShown: false, title: 'Sign in' }} />
        <Stack.Screen name="signup" options={{ headerShown: false, title: 'Sign up' }} />
      </Stack.Protected>
    </Stack>
    </WebShell>
  );
}

export default function RootLayout() {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000 } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <AuthProvider>
        <Routes />
      </AuthProvider>
    </QueryClientProvider>
  );
}
