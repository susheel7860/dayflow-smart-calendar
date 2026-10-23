/**
 * End-to-end-style UI flows on real screens with a real in-memory database.
 * Native services (speech, Google, notifications) are mocked in ./mocks.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { fakeGoogle, googleState, speechListeners } from './mocks';
import { router } from './router-mock';
import type { EventDraft } from '@/domain/types';
import { actions, useApp } from '@/state/app-store';

jest.mock('@/config', () => ({
  config: { supabaseUrl: '', supabaseAnonKey: '', googleWebClientId: 'test-client', googleIosClientId: '', privacyPolicyUrl: '' },
  authConfigured: false,
  googleConfigured: true,
}));

// Route all Google Sheets HTTP calls to the in-memory fake.
global.fetch = ((url: string, init?: any) => fakeGoogle.fetch(url, init)) as any;
// Sheets API "create spreadsheet" is not part of the values fake; emulate it here.
const origFetch = fakeGoogle.fetch;
fakeGoogle.fetch = async (url, init) => {
  if (url === 'https://sheets.googleapis.com/v4/spreadsheets' && init?.method === 'POST') {
    const id = `sheet-${fakeGoogle.sheets.size + 1}`;
    return { ok: true, status: 200, json: async () => ({ spreadsheetId: id, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${id}` }), text: async () => '' };
  }
  return origFetch(url, init);
};

const zone = 'America/New_York';

async function freshSession() {
  await act(async () => {
    await useApp.getState().close();
    await useApp.getState().openForUser({ id: `u-${Math.random()}`, email: null });
    await actions.updatePrefs({ timeZone: zone });
  });
  router.calls = [];
}

/** A future weekday 10:00–11:00 local, avoiding "now"-relative flakiness. */
function slot(daysAhead: number, hour: number, minutes = 60) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  d.setUTCHours(hour + 5, 0, 0, 0); // New York (approx.; exact zone is irrelevant to overlap tests)
  return { startAt: d.toISOString().replace('.000', ''), endAt: new Date(d.getTime() + minutes * 60000).toISOString().replace('.000', '') };
}

function draft(over: Partial<EventDraft> = {}): EventDraft {
  return { title: 'Existing', ...slot(3, 14), timeZone: zone, priority: 'medium', reminders: [], source: 'manual', ...over };
}

beforeEach(freshSession);
afterEach(() => jest.restoreAllMocks());
afterAll(() => useApp.getState().close());

describe('create & edit events', () => {
  it('creates an event from the form', async () => {
    const { EventForm } = require('@/features/event-form');
    const onSaved = jest.fn();
    await render(<EventForm initial={draft({ title: '' })} onSaved={onSaved} />);
    await fireEvent.changeText(screen.getByTestId('event-title'), 'Project review');
    await fireEvent.press(screen.getByTestId('save-event'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(onSaved.mock.calls[0][0]).toMatchObject({ title: 'Project review', status: 'planned' });
  });

  it('rejects an overlapping event, shows the conflict, and saves after picking a suggested slot', async () => {
    await act(async () => { expect((await actions.create(draft({ title: 'Event A' }))).ok).toBe(true); });
    const { EventForm } = require('@/features/event-form');
    const onSaved = jest.fn();
    const overlap = slot(3, 14);
    await render(<EventForm initial={draft({ title: 'Event B', startAt: new Date(Date.parse(overlap.startAt) + 30 * 60000).toISOString(), endAt: new Date(Date.parse(overlap.endAt) + 30 * 60000).toISOString() })} onSaved={onSaved} />);
    await fireEvent.press(screen.getByTestId('save-event'));
    expect(await screen.findByText(/overlaps with "Event A"/)).toBeTruthy();
    expect(screen.getByText(/• Event A/)).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
    const suggestion = screen.getAllByRole('button').find((b) => /AM|PM/.test(b.props.accessibilityLabel ?? '') && /–/.test(b.props.accessibilityLabel ?? ''));
    expect(suggestion).toBeTruthy();
    await fireEvent.press(suggestion!);
    await fireEvent.press(screen.getByTestId('save-event'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('edits (reschedules) an existing event to a valid slot', async () => {
    let id = '';
    await act(async () => {
      const r = await actions.create(draft({ title: 'Movable' }));
      if (r.ok) id = r.value.id;
    });
    const ev = await useApp.getState().services!.events.get(id);
    const { EventForm } = require('@/features/event-form');
    const onSaved = jest.fn();
    const later = slot(4, 9);
    await render(<EventForm initial={{ ...draft(), ...later, title: 'Movable' }} existing={ev!} onSaved={onSaved} />);
    await fireEvent.press(screen.getByTestId('save-event'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect((await useApp.getState().services!.events.get(id))!.rescheduleCount).toBe(1);
  });
});

describe('complete an event', () => {
  it('completes from the detail screen and queues a spreadsheet record', async () => {
    let id = '';
    await act(async () => {
      const r = await actions.create(draft({ title: 'Write report', ...slot(-1, 9) }));
      if (r.ok) id = r.value.id;
    });
    router.params = { id };
    const EventDetail = require('@/app/event/[id]').default;
    await render(<EventDetail />);
    await fireEvent.press(await screen.findByTestId('complete'));
    await fireEvent.changeText(screen.getByLabelText('Actual minutes (optional)'), '45');
    await fireEvent.press(screen.getByTestId('confirm-complete'));
    expect(await screen.findByText(/Completed .*/)).toBeTruthy();
    const ev = await useApp.getState().services!.events.get(id);
    expect(ev).toMatchObject({ status: 'completed', actualDurationMinutes: 45 });
    expect((await useApp.getState().services!.events.syncJobs())[0]).toMatchObject({ event_id: id, status: 'pending' });
  });
});

describe('voice assistant', () => {
  it('creates an event from mocked speech after confirmation', async () => {
    const Voice = require('@/app/voice').default;
    await render(<Voice />);
    await fireEvent.press(screen.getByTestId('mic'));
    await act(async () => {
      speechListeners.result?.forEach((f) => f({ isFinal: true, results: [{ transcript: 'Schedule a project review tomorrow from 3 to 4 PM' }] }));
    });
    expect(await screen.findByText('Check the details, then confirm')).toBeTruthy();
    expect(screen.getByTestId('event-title').props.value).toBe('Project review');
    await fireEvent.press(screen.getByTestId('save-event'));
    await waitFor(async () => expect(await useApp.getState().services!.events.listAll()).toHaveLength(1));
    expect((await useApp.getState().services!.events.listAll())[0]).toMatchObject({ title: 'Project review', source: 'voice' });
  });

  it('asks AM/PM instead of guessing, and falls back to typed input', async () => {
    const Voice = require('@/app/voice').default;
    await render(<Voice />);
    await fireEvent.changeText(screen.getByTestId('voice-input'), 'Schedule a call with Sam tomorrow at 3');
    await fireEvent.press(screen.getByTestId('interpret'));
    expect(await screen.findByText('Is that 3 AM or 3 PM?')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('3 PM'));
    expect(await screen.findByText('Check the details, then confirm')).toBeTruthy();
  });

  it('requires picking when "mark my workout as completed" is ambiguous', async () => {
    await act(async () => {
      await actions.create(draft({ title: 'Workout', ...slot(-1, 7) }));
      await actions.create(draft({ title: 'Workout', ...slot(-2, 7) }));
    });
    const Voice = require('@/app/voice').default;
    await render(<Voice />);
    await fireEvent.changeText(screen.getByTestId('voice-input'), 'Mark my workout as completed');
    await fireEvent.press(screen.getByTestId('interpret'));
    expect(await screen.findByText('Which one did you mean?')).toBeTruthy();
    const all = await useApp.getState().services!.events.listAll();
    expect(all.every((e) => e.status !== 'completed')).toBe(true);
  });
});

describe('Google Sheets integration', () => {
  beforeEach(() => {
    googleState.signedIn = false;
    googleState.revoked = false;
    fakeGoogle.failNext = null;
  });

  it('connects, syncs, disconnects and reconnects', async () => {
    let id = '';
    await act(async () => {
      const r = await actions.create(draft({ title: 'Done thing', ...slot(-1, 10) }));
      if (r.ok) id = r.value.id;
      await actions.complete(id);
    });
    const Integrations = require('@/app/integrations').default;
    const { unmount } = await render(<Integrations />);
    await fireEvent.press(screen.getByLabelText('Connect Google'));
    expect(await screen.findByText(/Connected\. Completed activities/)).toBeTruthy();
    const sheet = useApp.getState().sheets!;
    expect(fakeGoogle.rows(sheet.spreadsheetId).map((r) => r[0])).toContain(id);

    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.find((b) => b.text === 'Disconnect')?.onPress?.());
    await fireEvent.press(screen.getByLabelText('Disconnect'));
    await waitFor(() => expect(useApp.getState().sheets).toBeNull());
    expect(googleState.signedIn).toBe(false);
    await unmount();

    await render(<Integrations />);
    await fireEvent.press(await screen.findByLabelText('Connect Google'));
    await waitFor(() => expect(useApp.getState().sheets?.status).toBe('connected'));
  });

  it('recovers failed synchronization with a manual retry', async () => {
    const Integrations = require('@/app/integrations').default;
    await render(<Integrations />);
    await fireEvent.press(screen.getByLabelText('Connect Google'));
    expect(await screen.findByText(/Connected\. Completed activities/)).toBeTruthy();
    await act(async () => {
      fakeGoogle.failNext = { status: 503, times: 50 }; // Google outage
      const r = await actions.create(draft({ title: 'Flaky', ...slot(-1, 13) }));
      if (r.ok) await actions.complete(r.value.id); // first attempt fails and backs off
      await useApp.getState().services!.db.run("UPDATE sync_jobs SET max_attempts = 1, next_attempt_at = '2000-01-01T00:00:00Z'");
      await actions.syncNow(); // retries exhausted -> failed
    });
    await waitFor(() => expect(useApp.getState().syncCounts.failed).toBe(1));
    fakeGoogle.failNext = null;
    await fireEvent.press(await screen.findByLabelText('Retry 1 failed'));
    await waitFor(() => expect(useApp.getState().syncCounts).toMatchObject({ failed: 0, synced: 1 }));
  });

  it('shows reconnect when Google access expired, without losing records', async () => {
    const Integrations = require('@/app/integrations').default;
    await render(<Integrations />);
    await fireEvent.press(screen.getByLabelText('Connect Google'));
    expect(await screen.findByText(/Connected\. Completed activities/)).toBeTruthy();
    googleState.revoked = true;
    await act(async () => {
      const r = await actions.create(draft({ title: 'Later', ...slot(-1, 15) }));
      if (r.ok) await actions.complete(r.value.id);
    });
    expect(await screen.findByText('Google access expired')).toBeTruthy();
    expect(useApp.getState().syncCounts.pending).toBe(1);
  });
});
