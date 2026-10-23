import { DEFAULT_CATEGORIES, DEFAULT_PREFERENCES, type Category, type UserPreferences } from '../domain/types';
import type { SheetsDestination } from '../sync/sheets-worker';
import type { SqlDb } from './sql';

/** Preferences, categories and integration metadata — all stored on the device. */
export class SettingsRepository {
  private prefsCache: UserPreferences | null = null;
  private catCache: Category[] | null = null;

  constructor(private db: SqlDb, private newId: () => string) {}

  private async getKv<T>(key: string): Promise<T | null> {
    const r = await this.db.first<{ value: string }>('SELECT value FROM kv WHERE key = ?', [key]);
    return r ? (JSON.parse(r.value) as T) : null;
  }

  private async setKv(key: string, value: unknown): Promise<void> {
    if (value === null) await this.db.run('DELETE FROM kv WHERE key = ?', [key]);
    else await this.db.run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)]);
  }

  async prefs(): Promise<UserPreferences> {
    this.prefsCache ??= { ...DEFAULT_PREFERENCES, ...((await this.getKv<Partial<UserPreferences>>('prefs')) ?? {}) };
    return this.prefsCache;
  }

  async updatePrefs(patch: Partial<UserPreferences>): Promise<UserPreferences> {
    const next = { ...(await this.prefs()), ...patch };
    if (next.bufferMinutes < 0 || next.bufferMinutes > 240) throw new Error('Buffer must be 0–240 minutes');
    if (next.dayEnd <= next.dayStart) throw new Error('Day end must be after day start');
    await this.setKv('prefs', next);
    this.prefsCache = next;
    return next;
  }

  async onboarded(): Promise<boolean> {
    return (await this.getKv<boolean>('onboarded')) === true;
  }

  async setOnboarded(): Promise<void> {
    await this.setKv('onboarded', true);
  }

  async categories(): Promise<Category[]> {
    if (!this.catCache) {
      let rows = await this.db.all<Category>('SELECT id, key, name, color FROM categories ORDER BY created_at, name');
      if (!rows.length && !(await this.getKv('categories.seeded'))) {
        const now = new Date().toISOString();
        for (const c of DEFAULT_CATEGORIES) {
          await this.db.run('INSERT INTO categories (id, key, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [c.id, c.key ?? null, c.name, c.color, now, now]);
        }
        await this.setKv('categories.seeded', true);
        rows = DEFAULT_CATEGORIES;
      }
      this.catCache = rows;
    }
    return this.catCache;
  }

  async saveCategory(c: Partial<Category> & { name: string; color: string }): Promise<Category> {
    const name = c.name.trim();
    if (!name || name.length > 40) throw new Error('Category name must be 1–40 characters');
    if (!/^#[0-9A-Fa-f]{6}$/.test(c.color)) throw new Error('Invalid color');
    const now = new Date().toISOString();
    const id = c.id ?? this.newId();
    await this.db.run(
      `INSERT INTO categories (id, key, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, color = excluded.color, updated_at = excluded.updated_at`,
      [id, c.key ?? null, name, c.color, now, now],
    );
    this.catCache = null;
    return { id, key: c.key ?? null, name, color: c.color };
  }

  async deleteCategory(id: string): Promise<void> {
    await this.db.run('DELETE FROM categories WHERE id = ?', [id]); // events keep existing (category set to NULL)
    this.catCache = null;
  }

  sheetsDestination(): Promise<SheetsDestination | null> {
    return this.getKv<SheetsDestination>('sheets.destination');
  }

  async updateSheetsDestination(patch: Partial<SheetsDestination> | null): Promise<void> {
    if (patch === null) return this.setKv('sheets.destination', null);
    const cur = await this.sheetsDestination();
    if (!cur && !patch.spreadsheetId) return;
    await this.setKv('sheets.destination', { ...cur, ...patch });
  }
}
