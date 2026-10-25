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
  config: { googleWebClientId: '', googleIosClientId: '', privacyPolicyUrl: '' },
  googleConfigured: false,
}));

const zone = 'America/New_York';
const listAll = () => useApp.getState().services!.events.listAll();

beforeEach(async () => {
  await act(async () => {
    await useApp.getState().close();
    await useApp.getState().openForUser({ id: `u-${Math.random()}`, email: null, kind: 'local' });
    await actions.updatePrefs({ timeZone: zone });
  });
  router.calls = [];
  router.params = {};
  Object.assign(biometrics, { level: 2, result: { success: true }, prompts: 0 });
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => useApp.getState().close());

describe('requests from assistants and links', () => {
  const allow = () => act(async () => { await actions.updatePrefs({ assistantAccess: 'allowed' }); });

  it('asks permission first; Allow pre-fills but saves nothing until Confirm', async () => {
    router.params = { text: 'Schedule lunch tomorrow at 1 PM' };
    const Voice = require('@/app/voice').default;
    await render(<Voice />);
    expect(screen.getByText('Allow requests from assistants?')).toBeTruthy();
    expect(screen.queryByText('Check the details, then confirm')).toBeNull();
    expect(screen.getByTestId('voice-input').props.value).toBe('');
    await fireEvent.press(screen.getByTestId('assistant-allow'));
    expect(useApp.getState().prefs!.assistantAccess).toBe('allowed');
    expect(screen.getByText('Request from outside DayFlow')).toBeTruthy();
    expect(await screen.findByText('Check the details, then confirm')).toBeTruthy();
    expect(screen.getByTestId('event-title').props.value).toBe('Lunch');
    expect(await listAll()).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('save-event'));
    await waitFor(async () => expect(await listAll()).toHaveLength(1));
    expect((await listAll())[0]).toMatchObject({ title: 'Lunch', source: 'voice' });
  });

  it('“Only this time” pre-fills without remembering the choice', async () => {
    router.params = { text: 'Schedule lunch tomorrow at 1 PM' };
    const Voice = require('@/app/voice').default;
    await render(<Voice />);
    await fireEvent.press(screen.getByTestId('assistant-once'));
    expect(await screen.findByText('Check the details, then confirm')).toBeTruthy();
    expect(useApp.getState().prefs!.assistantAccess).toBe('ask');
  });

  it('“Don’t allow” drops the request and blocks later ones', async () => {
    router.params = { text: 'Schedule lunch tomorrow at 1 PM' };
    const Voice = require('@/app/voice').default;
    await render(<Voice />);
    await fireEvent.press(screen.getByTestId('assistant-deny'));
    expect(useApp.getState().prefs!.assistantAccess).toBe('blocked');
    expect(screen.getByText('A request from another app was blocked')).toBeTruthy();
    expect(screen.queryByText('Check the details, then confirm')).toBeNull();
    expect(screen.getByTestId('voice-input').props.value).toBe('');
    await screen.unmount();
    // A later request is not shown at all.
    router.params = { text: 'Schedule dinner tomorrow at 8 PM' };
    await render(<Voice />);
    expect(screen.getByText('A request from another app was blocked')).toBeTruthy();
    expect(screen.queryByText('Allow requests from assistants?')).toBeNull();
    expect(screen.queryByText(/dinner/i)).toBeNull();
  });

  it('cleans hidden characters out of incoming text', async () => {
    await allow();
    router.params = { text: '\u202ESchedule\u0000 gym\u200B tomorrow at 7 AM' };
    const Voice = require('@/app/voice').default;
    await render(<Voice />);
    expect(screen.getByTestId('voice-input').props.value).toBe('Schedule gym tomorrow at 7 AM');
    expect(await listAll()).toHaveLength(0);
  });

  it('ignores a destructive request until it is confirmed', async () => {
    await allow();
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

describe('events in the past', () => {
  function pastDraft() {
    const start = new Date(Date.now() - 3 * 3600000);
    return { title: 'Forgot to log', startAt: start.toISOString(), endAt: new Date(start.getTime() + 3600000).toISOString(), timeZone: zone, priority: 'medium' as const, reminders: [], source: 'manual' as const };
  }
  function answerAlert(button: string) {
    return jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find((b) => b.text === button)?.onPress?.();
    });
  }

  it('warns and does not save when the user chooses to change the time', async () => {
    const alert = answerAlert('Change time');
    const { EventForm } = require('@/features/event-form');
    const onSaved = jest.fn();
    await render(<EventForm initial={pastDraft()} onSaved={onSaved} />);
    expect(screen.getByText('This time has already passed')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('save-event'));
    await waitFor(() => expect(alert).toHaveBeenCalledWith('This time has already passed', expect.stringMatching(/is in the past/), expect.any(Array)));
    expect(onSaved).not.toHaveBeenCalled();
    expect(await listAll()).toHaveLength(0);
  });

  it('saves after “Save anyway” (e.g. logging something already done)', async () => {
    answerAlert('Save anyway');
    const { EventForm } = require('@/features/event-form');
    const onSaved = jest.fn();
    await render(<EventForm initial={pastDraft()} onSaved={onSaved} />);
    await fireEvent.press(screen.getByTestId('save-event'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(await listAll()).toHaveLength(1);
  });

  it('does not warn for future events', async () => {
    const alert = jest.spyOn(Alert, 'alert');
    const { EventForm } = require('@/features/event-form');
    const onSaved = jest.fn();
    const start = new Date(Date.now() + 26 * 3600000);
    await render(<EventForm initial={{ ...pastDraft(), startAt: start.toISOString(), endAt: new Date(start.getTime() + 3600000).toISOString() }} onSaved={onSaved} />);
    expect(screen.queryByText('This time has already passed')).toBeNull();
    await fireEvent.press(screen.getByTestId('save-event'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(alert).not.toHaveBeenCalled();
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

describe('sign-in without Google configured', () => {
  it('offers only "Continue without an account"', async () => {
    const SignInScreen = require('@/app/sign-in').default;
    await render(<SignInScreen />);
    expect(screen.queryByTestId('google-sign-in')).toBeNull();
    expect(screen.getByTestId('no-account')).toBeTruthy();
  });
});
