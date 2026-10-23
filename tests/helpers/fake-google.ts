import { randomUUID } from 'node:crypto';

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>;

/** Minimal fake of the Sheets v4 values API + Google token endpoint. */
export class FakeGoogle {
  sheets = new Map<string, string[][]>(); // `${spreadsheet}/${sheet}` -> rows
  calls: string[] = [];
  failNext: { status: number; body?: unknown; times: number } | null = null;
  tokenError: string | null = null;

  rows(spreadsheet: string, sheet = 'Completed') {
    return this.sheets.get(`${spreadsheet}/${sheet}`) ?? [];
  }

  fetch: FetchLike = async (url, init) => {
    this.calls.push(`${init?.method ?? 'GET'} ${decodeURIComponent(url)}`);
    const respond = (status: number, body: unknown = {}) => ({
      ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body),
    });
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      if (this.tokenError) return respond(400, { error: this.tokenError });
      return respond(200, { access_token: `at-${randomUUID()}`, expires_in: 3600, scope: 'drive.file' });
    }
    if (this.failNext && this.failNext.times > 0) {
      this.failNext.times--;
      return respond(this.failNext.status, this.failNext.body ?? { error: 'fail' });
    }
    const m = /spreadsheets\/([^/]+)\/values\/([^?:]+)(:append)?/.exec(decodeURIComponent(url));
    if (!m) return respond(404);
    const [, id, range, append] = m;
    const rm = /^'((?:[^']|'')+)'!([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/.exec(range)!;
    const key = `${id}/${rm[1].replace(/''/g, "'")}`;
    const rows = this.sheets.get(key) ?? [];
    this.sheets.set(key, rows);
    if (append) {
      const values = JSON.parse(init!.body!).values;
      rows.push(...values);
      return respond(200, { updates: { updatedRange: `'${rm[1]}'!A${rows.length}:O${rows.length}` } });
    }
    if ((init?.method ?? 'GET') === 'PUT') {
      const row = Number(rm[3]);
      const values = JSON.parse(init!.body!).values[0];
      while (rows.length < row) rows.push([]);
      rows[row - 1] = values;
      return respond(200, {});
    }
    if (!rm[3]) return respond(200, { values: rows.map((r) => [r[0] ?? '']) }); // A:A
    const start = Number(rm[3]);
    const end = rm[5] ? Number(rm[5]) : start;
    return respond(200, { values: rows.slice(start - 1, end) });
  };
}

