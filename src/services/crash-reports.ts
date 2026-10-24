import * as Sentry from '@sentry/react-native';
import type { Breadcrumb, ErrorEvent } from '@sentry/react-native';
import * as SecureStore from 'expo-secure-store';
import type { ComponentType } from 'react';

import { config } from '../config';

/**
 * Crash reports (Sentry). Off unless EXPO_PUBLIC_SENTRY_DSN is set, and the user can turn
 * them off in Settings. The choice is device-wide and read synchronously at start-up, so it
 * also covers native crashes that happen before any account database opens.
 *
 * Reports carry the error, stack trace, app version and device model only: no user id,
 * no screenshots, no request bodies, and no breadcrumbs that could contain calendar text.
 */
const KEY = 'crash_reports';

export const crashReportsConfigured = Boolean(config.sentryDsn);

let started = false;

export function crashReportsEnabled(): boolean {
  if (!crashReportsConfigured) return false;
  try {
    return SecureStore.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function initCrashReports(): void {
  if (started || !crashReportsEnabled()) return;
  started = true;
  Sentry.init({
    dsn: config.sentryDsn,
    sendDefaultPii: false,
    attachScreenshot: false,
    attachViewHierarchy: false,
    tracesSampleRate: 0,
    maxBreadcrumbs: 30,
    beforeBreadcrumb: scrubBreadcrumb,
    beforeSend: scrubEvent,
  });
}

export async function setCrashReports(on: boolean): Promise<void> {
  SecureStore.setItem(KEY, on ? 'on' : 'off');
  if (on) {
    initCrashReports();
  } else if (started) {
    started = false;
    await Sentry.close();
  }
}

/** Keeps only breadcrumbs that cannot hold user text: app lifecycle and request hosts. */
export function scrubBreadcrumb(b: Breadcrumb): Breadcrumb | null {
  if (b.category === 'app.lifecycle' || b.category === 'device.event') return { ...b, message: undefined, data: undefined };
  if (b.category === 'xhr' || b.category === 'fetch') {
    const url = typeof b.data?.url === 'string' ? hostOf(b.data.url) : undefined;
    return { ...b, message: undefined, data: { url, method: b.data?.method, status_code: b.data?.status_code } };
  }
  // console, touch (labels show event titles), navigation (params carry voice text), etc.
  return null;
}

export function scrubEvent(e: ErrorEvent): ErrorEvent | null {
  if (!crashReportsEnabled()) return null;
  delete e.user;
  delete e.request;
  delete e.extra;
  if (e.contexts) e.contexts = { ...e.contexts, state: undefined };
  for (const ex of e.exception?.values ?? []) if (ex.value) ex.value = scrubText(ex.value);
  if (e.message) e.message = scrubText(e.message);
  return e;
}

/** Event times are personal: blank out dates and clock times in error text. */
export function scrubText(s: string): string {
  return s
    .replace(/\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?/g, '<date>')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, '<time>');
}

function hostOf(url: string): string | undefined {
  const m = /^[a-z]+:\/\/([^/?#]+)/i.exec(url);
  return m?.[1];
}

export const wrapRoot = <P extends Record<string, unknown>>(C: ComponentType<P>) =>
  crashReportsConfigured ? Sentry.wrap(C) : C;
