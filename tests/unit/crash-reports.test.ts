/** Crash reports must never carry calendar text, user ids or event times. */
import * as mockSentry from '@sentry/react-native';
import * as SecureStore from 'expo-secure-store';

import { crashReportsEnabled, initCrashReports, scrubBreadcrumb, scrubEvent, scrubText, setCrashReports } from '@/services/crash-reports';

jest.mock('@sentry/react-native', () => ({ init: jest.fn(), close: jest.fn(async () => true), wrap: (c: unknown) => c }));
jest.mock('expo-secure-store', () => {
  const values: Record<string, string> = {};
  return { values, getItem: (k: string) => values[k] ?? null, setItem: (k: string, v: string) => void (values[k] = v) };
});
jest.mock('@/config', () => ({ config: { sentryDsn: 'https://public@o0.ingest.sentry.io/0' } }));

const mockStore = (SecureStore as unknown as { values: Record<string, string> }).values;
const sentry = mockSentry as unknown as { init: jest.Mock; close: jest.Mock };

beforeEach(() => {
  for (const k of Object.keys(mockStore)) delete mockStore[k];
  sentry.init.mockClear();
  sentry.close.mockClear();
});

test('drops breadcrumbs that can hold user text', () => {
  expect(scrubBreadcrumb({ category: 'console', message: 'Dentist at 3' })).toBeNull();
  expect(scrubBreadcrumb({ category: 'touch', message: 'Mark Dentist as completed' })).toBeNull();
  expect(scrubBreadcrumb({ category: 'navigation', data: { to: '/voice?text=Dentist' } })).toBeNull();
});

test('keeps only the host of network requests', () => {
  const b = scrubBreadcrumb({ category: 'fetch', message: 'x', data: { url: 'https://sheets.googleapis.com/v4/spreadsheets/abc123/values?x=1', method: 'POST', status_code: 200 } });
  expect(b?.data).toEqual({ url: 'sheets.googleapis.com', method: 'POST', status_code: 200 });
  expect(b?.message).toBeUndefined();
});

test('removes user, request, extra and event times', () => {
  const e = scrubEvent({
    type: undefined,
    user: { email: 'me@example.com' },
    request: { url: 'x' },
    extra: { title: 'Dentist' },
    exception: { values: [{ type: 'Error', value: 'Invalid timestamp: 2030-01-07T19:00:00Z at 7:30' }] },
  } as any)!;
  expect(e.user).toBeUndefined();
  expect(e.request).toBeUndefined();
  expect(e.extra).toBeUndefined();
  expect(e.exception!.values![0].value).toBe('Invalid timestamp: <date> at <time>');
  expect(scrubText('Invalid local date/time 2030-01-07 09:00 in UTC')).toBe('Invalid local date/time <date> in UTC');
});

test('on by default; turning off stops sending and survives restarts', async () => {
  expect(crashReportsEnabled()).toBe(true);
  initCrashReports();
  expect(sentry.init).toHaveBeenCalledTimes(1);
  expect(sentry.init.mock.calls[0][0]).toMatchObject({ sendDefaultPii: false, attachScreenshot: false, attachViewHierarchy: false });
  await setCrashReports(false);
  expect(sentry.close).toHaveBeenCalled();
  expect(crashReportsEnabled()).toBe(false);
  expect(scrubEvent({ type: undefined } as any)).toBeNull();
  await setCrashReports(true);
  expect(sentry.init).toHaveBeenCalledTimes(2);
});
