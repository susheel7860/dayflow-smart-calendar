/**
 * Google sign-in without a server: the session lives in the keystore, sign-in asks for
 * name and email only, and Sheets reuses the same account.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { googleState, secureValues } from './mocks';
import SignInScreen from '@/app/sign-in';
import { connectGoogle } from '@/services/google';
import { currentUser, deleteAccount, LOCAL_USER, onAuthChange, signOut, type AuthUser } from '@/services/auth';

jest.mock('@/config', () => ({
  config: { googleWebClientId: 'test-client', googleIosClientId: '', privacyPolicyUrl: '' },
  googleConfigured: true,
}));

let seen: (AuthUser | null)[] = [];
let off: () => void;
beforeEach(() => {
  for (const k of Object.keys(secureValues)) delete secureValues[k];
  Object.assign(googleState, { signedIn: false, revoked: false, sheetsScope: false, signIns: 0, cancel: false });
  seen = [];
  off = onAuthChange((u) => seen.push(u));
});
afterEach(() => off());

test('Continue with Google stores a local session with name and email only', async () => {
  await render(<SignInScreen />);
  await act(async () => { fireEvent.press(screen.getByTestId('google-sign-in')); });
  await waitFor(() => expect(seen).toHaveLength(1));
  expect(seen[0]).toEqual({ id: 'g-1234567890', email: 'me@example.com', name: 'Me', kind: 'google' });
  expect(await currentUser()).toEqual(seen[0]);
  expect(googleState.sheetsScope).toBe(false);
});

test('closing the Google account picker signs nobody in and shows no error', async () => {
  googleState.cancel = true;
  await render(<SignInScreen />);
  await act(async () => { fireEvent.press(screen.getByTestId('google-sign-in')); });
  expect(seen).toEqual([]);
  expect(await currentUser()).toBeNull();
  expect(screen.queryByText(/Could not sign in/)).toBeNull();
});

test('Continue without an account opens the local profile', async () => {
  await render(<SignInScreen />);
  await act(async () => { fireEvent.press(screen.getByTestId('no-account')); });
  await waitFor(() => expect(seen).toEqual([LOCAL_USER]));
  expect((await currentUser())?.id).toBe('local-dev');
});

test('connecting Sheets reuses the signed-in account and only then asks for Drive access', async () => {
  await render(<SignInScreen />);
  await act(async () => { fireEvent.press(screen.getByTestId('google-sign-in')); });
  await waitFor(() => expect(seen).toHaveLength(1));
  expect(await connectGoogle()).toEqual({ email: 'me@example.com' });
  expect(googleState.signIns).toBe(1);
  expect(googleState.sheetsScope).toBe(true);
});

test('sign out ends the session; delete also removes Google access', async () => {
  await render(<SignInScreen />);
  await act(async () => { fireEvent.press(screen.getByTestId('google-sign-in')); });
  await waitFor(() => expect(seen).toHaveLength(1));
  await signOut();
  expect(await currentUser()).toBeNull();
  expect(seen.at(-1)).toBeNull();

  await act(async () => { fireEvent.press(screen.getByTestId('google-sign-in')); });
  await connectGoogle();
  await deleteAccount();
  expect(await currentUser()).toBeNull();
  expect(googleState.signedIn).toBe(false);
  expect(googleState.sheetsScope).toBe(false);
});

test('a damaged or tampered session is ignored', async () => {
  secureValues['dayflow.session'] = '{not json';
  expect(await currentUser()).toBeNull();
  secureValues['dayflow.session'] = JSON.stringify({ id: 'x', kind: 'admin' });
  expect(await currentUser()).toBeNull();
});
