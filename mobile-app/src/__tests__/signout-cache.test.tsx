import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { AuthProvider, useAuth } from '../features/auth/AuthContext';

const me = { id: 'u1', email: 'a@b.test', fullName: 'Reception One', roles: ['RECEPTIONIST'], permissions: [], tenant: null, facilities: [] };

let expire: (() => void) | undefined;
jest.mock('../api/client', () => ({
  ApiError: class extends Error {},
  apiFetch: jest.fn(async (path: string) => (path.endsWith('/auth/me') ? me : path.endsWith('/auth/login') ? { accessToken: 'a', refreshToken: 'r' } : {})),
  setSessionExpiredHandler: (fn: (() => void) | undefined) => {
    expire = fn;
  },
}));
jest.mock('../api/session', () => ({
  loadTokens: jest.fn(async () => ({ accessToken: 'a', refreshToken: 'r' })),
  saveTokens: jest.fn(async () => undefined),
  clearTokens: jest.fn(async () => undefined),
}));

/** A signed-in session with another patient's details already cached, as after using the app. */
async function signedInWithCachedPatient() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  client.setQueryData(['patients', 'search', 'asha'], { items: [{ id: 'p1', fullName: 'Asha Patient', phone: '+919800000001' }] });
  client.setQueryData(['encounter', 'e1'], { diagnoses: ['confidential'] });
  const auth: { current?: ReturnType<typeof useAuth> } = {};
  function Probe() {
    auth.current = useAuth();
    return <Text>{auth.current.status}</Text>;
  }
  expire = undefined;
  const view = await render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <Probe />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(auth.current!.status).toBe('signedIn'));
  expect(client.getQueryCache().getAll()).toHaveLength(2);
  return { client, view, auth: () => auth.current! };
}

describe('signing out forgets cached patient data', () => {
  it('on sign out', async () => {
    const { client, view, auth } = await signedInWithCachedPatient();
    await act(() => auth().signOut());
    await waitFor(() => expect(auth().status).toBe('signedOut'));
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(client.getQueryData(['patients', 'search', 'asha'])).toBeUndefined();
    await view.unmount();
  });

  it('when the session expires', async () => {
    const { client, view, auth } = await signedInWithCachedPatient();
    expect(expire).toBeDefined();
    await act(async () => expire!());
    await waitFor(() => expect(auth().status).toBe('signedOut'));
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    await view.unmount();
  });

  it('before the next user signs in', async () => {
    const { client, view, auth } = await signedInWithCachedPatient();
    await act(() => auth().signIn({ email: 'b@b.test', password: 'x', tenantCode: '' } as never));
    expect(client.getQueryData(['patients', 'search', 'asha'])).toBeUndefined();
    await view.unmount();
  });
});
