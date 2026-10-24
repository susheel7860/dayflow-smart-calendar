/**
 * Assistant entry points, app lock and one-tap completion, on real screens with a real
 * in-memory database. Native modules are mocked in ./mocks.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert, AppState, Text } from 'react-native';

import { biometrics } from './mocks';
import { router } from './router-mock';
import { actions, useApp } from '@/state/app-store';

jest.mock('@/config', () => ({
  config: { supabaseUrl: '', supabaseAnonKey: '', googleWebClientId: '', googleIosClientId: '', privacyPolicyUrl: '' },
  authConfigured: false,
  googleConfigured: false,
}));

const zone = 'America/New_York';
const listAll = () => useApp.getState().services!.events.listAll();

beforeEach(async () => {
  await act(async () => {
    await useApp.getState().close();
    await useApp.getState().openForUser({ id: `u-${Math.random()}`, email: null });
    await actions.updatePrefs({ timeZone: zone });
  });
  router.calls = [];
  router.params = {};
  Object.assign(biometrics, { level: 2, result: { success: true }, prompts: 0 });
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => useApp.getState().close());

describe('requests from assistants and links', () => {
  it('pre-fills the voice screen but saves nothing until the user confirms', async () => {
    router.params = { text: 'Schedule lunch tomorrow at 1 PM' };
    const Voice = require('@/app/voice').default;
    await render(<Voice />);
    expect(screen.getByText('Request from outside DayFlow')).toBeTruthy();
    expect(await screen.findByText('Check the details, then confirm')).toBeTruthy();
    expect(screen.getByTestId('event-title').props.value).toBe('Lunch');
    expect(await listAll()).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('save-event'));
    await waitFor(async () => expect(await listAll()).toHaveLength(1));
    expect((await listAll())[0]).toMatchObject({ title: 'Lunch', source: 'voice' });
  });

  it('cleans hidden characters out of incoming text', async () => {
    router.params = { text: '‮Schedule\u0000 gym​ tomorrow at 7 AM' };
    const Voice = require('@/app/voice').default;
    await render(<Voice />);
    expect(screen.getByTestId('voice-input').props.value).toBe('Schedule gym tomorrow at 7 AM');
    expect(await listAll()).toHaveLength(0);
  });

  it('ignores a destructive request until it is confirmed', async () => {
    await act(async () => {
      const start = new Date(Date.now() + 2 * 86400000);
      start.setUTCHours(18, 0, 0, 0);
      await actions.create({ title: 'Dentist', startAt: start.toISOString(), endAt: new Date(start.getTime() + 3600000).toISOString(), timeZone: zone, priority: 'medium', reminders: [], source: 'manual' });
    });
    router.params = { text: 'Cancel my dentist appointment' };
    const Voice = require('@/app/voice').default;
    await render(<Voice />);
    expect(await screen.findByTestId('voice-confirm')).toBeTruthy();
    expect((await listAll())[0].status).toBe('planned');
  });
});

describe('app lock', () => {
  async function lockedGate() {
    await act(async () => {
      await actions.updatePrefs({ appLock: true });
      useApp.getState().setLocked(true);
    });
    const { AppLockGate } = require('@/features/app-lock-gate');
    await render(<AppLockGate><Text>Secret plans</Text></AppLockGate>);
  }

  it('stays locked when authentication is cancelled', async () => {
    biometrics.result = { success: false, error: 'user_cancel' };
    await lockedGate();
    expect(screen.getByText('DayFlow is locked')).toBeTruthy();
    await waitFor(() => expect(biometrics.prompts).toBeGreaterThan(0));
    expect(useApp.getState().locked).toBe(true);
    // Content underneath is hidden from screen readers while locked.
    expect(screen.queryByText('Secret plans')).toBeNull();
  });

  it('unlocks after successful authentication', async () => {
    biometrics.result = { success: false, error: 'user_cancel' };
    await lockedGate();
    biometrics.result = { success: true };
    await fireEvent.press(screen.getByTestId('unlock'));
    await waitFor(() => expect(useApp.getState().locked).toBe(false));
    expect(screen.queryByText('DayFlow is locked')).toBeNull();
    expect(screen.getByText('Secret plans')).toBeTruthy();
  });

  function captureAppState() {
    const listeners: ((s: string) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, l: (s: string) => void) => {
      listeners.push(l);
      return { remove: () => undefined };
    }) as any);
    return async (state: string) => act(async () => listeners.forEach((l) => l(state)));
  }

  it('does not re-prompt in a loop when Face ID briefly makes the app inactive', async () => {
    const emit = captureAppState();
    biometrics.result = { success: false, error: 'user_cancel' };
    await lockedGate();
    await waitFor(() => expect(biometrics.prompts).toBe(1));
    await emit('inactive');
    await emit('active');
    await emit('inactive');
    await emit('active');
    expect(biometrics.prompts).toBe(1);
    expect(useApp.getState().locked).toBe(true);
  });

  it('locks again after 30 seconds in the background, not after a quick switch', async () => {
    const emit = captureAppState();
    await lockedGate();
    await waitFor(() => expect(useApp.getState().locked).toBe(false));
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    await emit('background');
    now.mockReturnValue(1_010_000);
    await emit('active');
    expect(useApp.getState().locked).toBe(false);
    expect(screen.getByText('Secret plans')).toBeTruthy();
    now.mockReturnValue(2_000_000);
    await emit('background');
    expect(screen.getByText('DayFlow is locked')).toBeTruthy(); // hidden in the app switcher
    now.mockReturnValue(2_031_000);
    await emit('active');
    await waitFor(() => expect(biometrics.prompts).toBe(2));
  });

  it('cannot be turned on without a phone screen lock', async () => {
    biometrics.level = 0;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const Settings = require('@/app/(tabs)/settings').default;
    await render(<Settings />);
    await fireEvent(screen.getByLabelText('App lock'), 'valueChange', true);
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Set up a screen lock first', expect.any(String), undefined));
    expect(useApp.getState().prefs!.appLock).toBe(false);
  });

  it('turns on only after the owner authenticates', async () => {
    const Settings = require('@/app/(tabs)/settings').default;
    await render(<Settings />);
    biometrics.result = { success: false, error: 'user_cancel' };
    await fireEvent(screen.getByLabelText('App lock'), 'valueChange', true);
    await waitFor(() => expect(biometrics.prompts).toBe(1));
    expect(useApp.getState().prefs!.appLock).toBe(false);
    biometrics.result = { success: true };
    await fireEvent(screen.getByLabelText('App lock'), 'valueChange', true);
    await waitFor(() => expect(useApp.getState().prefs!.appLock).toBe(true));
    // Turning it on does not lock the person out of the session they are in.
    expect(useApp.getState().locked).toBe(false);
  });
});

describe('Today screen', () => {
  it('completes an event with one tap', async () => {
    await act(async () => {
      const start = new Date(Date.now() - 20 * 60000);
      await actions.create({ title: 'Standup', startAt: start.toISOString(), endAt: new Date(start.getTime() + 40 * 60000).toISOString(), timeZone: zone, priority: 'medium', reminders: [], source: 'manual' });
    });
    const Home = require('@/app/(tabs)/index').default;
    await render(<Home />);
    expect(await screen.findByText('HAPPENING NOW')).toBeTruthy();
    await fireEvent.press(await screen.findByLabelText('Mark Standup as completed'));
    await waitFor(async () => expect((await listAll())[0].status).toBe('completed'));
  });

  it('opens a day from the week strip in the calendar', async () => {
    const Home = require('@/app/(tabs)/index').default;
    await render(<Home />);
    const today = screen.getAllByRole('button').find((b) => /, today/.test(b.props.accessibilityLabel ?? ''))!;
    await fireEvent.press(today);
    expect(router.calls.at(-1)).toMatchObject({ method: 'push', arg: { pathname: '/calendar', params: { date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) } } });
  });
});

describe('Siri requests', () => {
  it('routes known intents and ignores everything else', () => {
    const { routeForIntent } = require('@/services/assistant-intents');
    expect(routeForIntent({ name: 'addEvent', params: { text: ' Gym‮ at 7 AM ' } })).toEqual({ pathname: '/voice', params: { text: 'Gym at 7 AM' } });
    expect(routeForIntent({ name: 'addEvent', params: { text: 42 } })).toEqual({ pathname: '/voice' });
    expect(routeForIntent({ name: 'addEvent' })).toEqual({ pathname: '/voice' });
    expect(routeForIntent({ name: 'showToday' })).toEqual({ pathname: '/' });
    expect(routeForIntent({ name: 'deleteEverything', params: {} })).toBeNull();
  });
});
