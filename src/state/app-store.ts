import { randomUUID } from 'expo-crypto';
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';

import { EventRepository, type CompletionInput, type EditScope } from '../data/event-repository';
import { openExpoDb } from '../data/expo-sqlite-db';
import { SettingsRepository } from '../data/settings-repository';
import { migrate, type SqlDb } from '../data/sql';
import { addMinutes } from '../domain/time';
import type { CalendarEvent, Category, EventDraft, EventStatus, MutationResult, TimeRange, UserPreferences } from '../domain/types';
import { deviceBusy } from '../services/device-calendar';
import { googleAccessToken } from '../services/google';
import { cancelAllReminders, syncReminders } from '../services/notifications';
import type { AuthUser } from '../services/auth';
import { SheetsSyncWorker, type SheetsDestination } from '../sync/sheets-worker';

export interface Services {
  db: SqlDb & { close(): Promise<void>; deleteFile(): Promise<void> };
  events: EventRepository;
  settings: SettingsRepository;
  worker: SheetsSyncWorker;
}

interface AppState {
  user: AuthUser | null;
  services: Services | null;
  prefs: UserPreferences | null;
  categories: Category[];
  onboarded: boolean;
  sheets: SheetsDestination | null;
  syncCounts: { pending: number; syncing: number; synced: number; failed: number };
  /** Bumped after every data change so screens re-query. */
  revision: number;
  online: boolean;
  /** App lock: content is covered until the user authenticates. */
  locked: boolean;
  setLocked(locked: boolean): void;
  openForUser(user: AuthUser): Promise<void>;
  close(opts?: { wipe?: boolean }): Promise<void>;
  setOnline(online: boolean): void;
  reloadMeta(): Promise<void>;
  touch(): void;
}

export const useApp = create<AppState>((set, get) => ({
  user: null,
  services: null,
  prefs: null,
  categories: [],
  onboarded: false,
  sheets: null,
  syncCounts: { pending: 0, syncing: 0, synced: 0, failed: 0 },
  revision: 0,
  online: true,
  locked: false,

  setLocked(locked) {
    set({ locked });
  },

  async openForUser(user) {
    if (get().user?.id === user.id && get().services) return;
    await get().close();
    // One database per account keeps people separated on shared devices.
    const db = await openExpoDb(`dayflow-${user.id.replace(/[^a-zA-Z0-9-]/g, '')}.db`);
    await migrate(db);
    const settings = new SettingsRepository(db, randomUUID);
    const events = new EventRepository(db, { newId: randomUUID, prefs: () => settings.prefs(), categories: () => settings.categories() });
    const worker = new SheetsSyncWorker({
      db, fetchFn: (url, init) => fetch(url, init), accessToken: googleAccessToken,
      destination: () => settings.sheetsDestination(),
      onDestinationChange: async (p) => {
        await settings.updateSheetsDestination(p);
        const sheets = await settings.sheetsDestination();
        // Ignore late callbacks from a session that has since been closed or switched.
        if (get().services?.db === db) set({ sheets });
      },
    });
    set({ user, services: { db, events, settings, worker } });
    await get().reloadMeta();
    if (get().prefs?.appLock) set({ locked: true });
    // Housekeeping on open: missed events, rolling series horizon, reminders, pending sync.
    await events.markMissed().catch(() => 0);
    await events.extendSeriesHorizons().catch(() => 0);
    void afterChange({ sync: true });
  },

  async close(opts) {
    const s = get().services;
    if (!s) return;
    if (opts?.wipe) {
      await cancelAllReminders(s.db).catch(() => undefined);
      await s.db.deleteFile();
    } else {
      await s.db.close();
    }
    set({ user: null, services: null, prefs: null, categories: [], onboarded: false, sheets: null, locked: false });
  },

  setOnline(online) {
    const was = get().online;
    set({ online });
    if (online && !was) void afterChange({ sync: true });
  },

  async reloadMeta() {
    const s = get().services;
    if (!s) return;
    const [prefs, categories, onboarded, sheets, syncCounts] = await Promise.all([
      s.settings.prefs(), s.settings.categories(), s.settings.onboarded(), s.settings.sheetsDestination(), s.worker.counts(),
    ]);
    if (get().services !== s) return;
    set({ prefs, categories, onboarded, sheets, syncCounts });
  },

  touch() {
    set((st) => ({ revision: st.revision + 1 }));
  },
}));

function svc(): Services {
  const s = useApp.getState().services;
  if (!s) throw new Error('Not signed in');
  return s;
}

/** After any change: refresh screens, reconcile reminders, and push pending sheet rows. */
async function afterChange(opts: { sync?: boolean } = {}) {
  const st = useApp.getState();
  const s = st.services;
  if (!s) return;
  st.touch();
  const prefs = await s.settings.prefs();
  const now = new Date().toISOString();
  const upcoming = await s.events.listRange({ start: now, end: addMinutes(now, 15 * 24 * 60) });
  await syncReminders(s.db, upcoming, prefs.timeZone, prefs.notificationsEnabled).catch(() => undefined);
  if (opts.sync && st.online && st.sheets?.status === 'connected') {
    await s.worker.runOnce().catch(() => undefined);
  }
  const syncCounts = await s.worker.counts();
  if (useApp.getState().services !== s) return; // session closed meanwhile
  useApp.setState({ syncCounts });
  useApp.getState().touch();
}

async function externalBusy(range: TimeRange): Promise<NonNullable<Parameters<EventRepository['create']>[1]>['externalBusy']> {
  const prefs = await svc().settings.prefs();
  if (!prefs.checkDeviceCalendars) return [];
  // Look a little beyond the range so recurring checks see nearby busy time.
  return deviceBusy({ start: addMinutes(range.start, -24 * 60), end: addMinutes(range.end, 24 * 60 * 400) });
}

/** All event mutations used by screens and the voice assistant. */
export const actions = {
  async create(draft: EventDraft): Promise<MutationResult<CalendarEvent>> {
    const r = await svc().events.create(draft, { externalBusy: await externalBusy({ start: draft.startAt, end: draft.endAt }) });
    if (r.ok) await afterChange();
    return r;
  },
  async update(id: string, patch: Partial<EventDraft>, scope: EditScope, expectedVersion?: number) {
    const cur = await svc().events.get(id);
    const busy = cur ? await externalBusy({ start: patch.startAt ?? cur.startAt, end: patch.endAt ?? cur.endAt }) : [];
    const r = await svc().events.update(id, patch, { scope, expectedVersion, externalBusy: busy });
    if (r.ok) await afterChange({ sync: true });
    return r;
  },
  async complete(id: string, input: CompletionInput = {}) {
    const r = await svc().events.complete(id, input);
    if (r.ok) await afterChange({ sync: true });
    return r;
  },
  async setStatus(id: string, status: Exclude<EventStatus, 'completed'>) {
    const r = await svc().events.setStatus(id, status);
    if (r.ok) await afterChange({ sync: true });
    return r;
  },
  async remove(id: string, scope: EditScope) {
    const r = await svc().events.remove(id, scope);
    if (r.ok) await afterChange({ sync: true });
    return r;
  },
  async checkAvailability(range: TimeRange, opts: { excludeIds?: string[]; recurrence?: EventDraft['recurrence']; timeZone: string }) {
    return svc().events.checkAvailability(range, { ...opts, externalBusy: await externalBusy(range) });
  },
  async updatePrefs(patch: Partial<UserPreferences>) {
    await svc().settings.updatePrefs(patch);
    await useApp.getState().reloadMeta();
    await afterChange();
  },
  async saveCategory(c: Partial<Category> & { name: string; color: string }) {
    await svc().settings.saveCategory(c);
    await useApp.getState().reloadMeta();
    useApp.getState().touch();
  },
  async deleteCategory(id: string) {
    await svc().settings.deleteCategory(id);
    await useApp.getState().reloadMeta();
    useApp.getState().touch();
  },
  async syncNow() {
    const r = await svc().worker.runOnce();
    await useApp.getState().reloadMeta();
    return r;
  },
  async retrySync() {
    await svc().worker.retry();
    return actions.syncNow();
  },
  refresh: () => afterChange({ sync: true }),
};

/** Load events overlapping a range; re-runs on every data change. */
export function useEvents(range: TimeRange | null) {
  const revision = useApp((s) => s.revision);
  const services = useApp((s) => s.services);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const key = range ? `${range.start}|${range.end}` : '';
  useEffect(() => {
    let alive = true;
    if (!services || !range) return;
    services.events.listRange(range).then((e) => {
      if (alive) {
        setEvents(e);
        setLoading(false);
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services, revision, key]);
  return { events, loading };
}

/**
 * Generic data hook bound to the change revision. `deps` must be primitives
 * (ids, strings, numbers); the query re-runs when they or the data change.
 */
export function useQuery<T>(fn: (s: Services) => Promise<T>, deps: (string | number | boolean | null | undefined)[], initial: T) {
  const revision = useApp((s) => s.revision);
  const services = useApp((s) => s.services);
  const [data, setData] = useState<T>(initial);
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  const key = deps.join('\u0001');
  useEffect(() => {
    let alive = true;
    if (services) latest.current(services).then((d) => alive && setData(d));
    return () => {
      alive = false;
    };
  }, [services, revision, key]);
  return data;
}
