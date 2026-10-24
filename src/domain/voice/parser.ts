import { DateTime } from 'luxon';

import { WEEKDAYS } from '../time';
import type { RecurrenceRule, Weekday } from '../types';
import { LEXICON } from './lexicon';

/**
 * Rule-based natural-language command parser.
 *
 * Design rules (safety):
 *  - It never invents a date or time: anything missing or ambiguous is returned
 *    as an `issue` that the UI must resolve with the user.
 *  - It only extracts structured fields; the transcription text is never executed
 *    or interpolated into queries.
 *  - Relative dates are resolved against `now` in the user's IANA zone via Luxon.
 */

export interface ClockTime {
  hour: number; // 0-23 once resolved; 1-12 when meridiem unknown
  minute: number;
  meridiemKnown: boolean;
}

export type IssueKind = 'meridiem' | 'date' | 'time' | 'title' | 'target' | 'unsupported';

export interface ParseIssue {
  kind: IssueKind;
  question: string;
  /** Candidate answers the UI can show as chips. */
  options?: { label: string; patch: Partial<ParsedFields> }[];
}

export interface ParsedFields {
  title?: string;
  date?: string; // yyyy-MM-dd local
  start?: ClockTime;
  end?: ClockTime;
  durationMinutes?: number;
  recurrence?: RecurrenceRule;
}

export interface TargetQuery {
  /** Words describing the event ("project meeting"). */
  words: string[];
  date?: string;
  time?: ClockTime;
}

export type ParsedCommand =
  | { intent: 'create'; fields: ParsedFields; issues: ParseIssue[]; transcript: string }
  | { intent: 'reschedule'; target: TargetQuery; fields: ParsedFields; issues: ParseIssue[]; transcript: string }
  | { intent: 'complete'; target: TargetQuery; issues: ParseIssue[]; transcript: string }
  | { intent: 'cancel'; target: TargetQuery; issues: ParseIssue[]; transcript: string }
  | { intent: 'query'; range: { from: string; to: string; label: string }; issues: ParseIssue[]; transcript: string }
  | { intent: 'unknown'; issues: ParseIssue[]; transcript: string };

export interface ParseContext {
  now: string; // ISO instant
  zone: string;
}

const STOP_WORDS = new Set(['a', 'an', 'the', 'my', 'me', 'for', 'on', 'at', 'to', 'please', 'with', 'of', 'i', 'have', 'as', 'event', 'events', 'karo', 'kar', 'do', 'hai', 'ko', 'ka', 'ki', 'mera', 'meri']);
const WEEKDAY_NAMES = Object.keys(LEXICON.weekdays).sort((a, b) => b.length - a.length).join('|');
const MONTH_NAMES = Object.keys(LEXICON.months).sort((a, b) => b.length - a.length).join('|');
const NUM_WORDS = Object.keys(LEXICON.numbers).sort((a, b) => b.length - a.length).join('|');

const T = `(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm)?`;

export function normalize(text: string): string {
  let s = ` ${text.toLowerCase()} `
    .replace(/\b([ap])\.\s?m\.?/g, '$1m')
    .replace(/[“”"!?,;]/g, ' ')
    .replace(/(\d)\s*(am|pm)\b/g, '$1 $2')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ');
  s = s.replace(new RegExp(`\\b(${NUM_WORDS})\\b(?=\\s*(am|pm|baje|o'?clock|to|-|and|minutes?|mins?|hours?|hrs?|days?|weeks?))`, 'g'), (m) => String(LEXICON.numbers[m]));
  s = s.replace(/\b(\d{1,2}) (am|pm)\b/g, '$1$2');
  return s.replace(/\.(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Mutable working text: matched phrases are blanked out so the remainder becomes the title. */
class Cursor {
  constructor(public text: string) {}
  take(re: RegExp): RegExpMatchArray | null {
    const m = this.text.match(re);
    if (m && m.index != null) {
      this.text = (this.text.slice(0, m.index) + ' ' + this.text.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim();
    }
    return m;
  }
}

function clock(h: string, m: string | undefined, mer: string | undefined): ClockTime | null {
  let hour = Number(h);
  const minute = m ? Number(m) : 0;
  if (hour > 23 || minute > 59) return null;
  if (mer) {
    if (hour < 1 || hour > 12) return null;
    if (mer === 'pm' && hour !== 12) hour += 12;
    if (mer === 'am' && hour === 12) hour = 0;
    return { hour, minute, meridiemKnown: true };
  }
  // 24h notation (0, 13-23) is unambiguous.
  if (hour === 0 || hour > 12) return { hour, minute, meridiemKnown: true };
  return { hour, minute, meridiemKnown: false };
}

function applyMeridiem(t: ClockTime, pm: boolean): ClockTime {
  if (t.meridiemKnown) return t;
  let hour = t.hour % 12;
  if (pm) hour += 12;
  return { hour, minute: t.minute, meridiemKnown: true };
}

function extractTimes(c: Cursor): { start?: ClockTime; end?: ClockTime; durationMinutes?: number } {
  const out: { start?: ClockTime; end?: ClockTime; durationMinutes?: number } = {};
  const special = (w: string): ClockTime => (w === 'noon' ? { hour: 12, minute: 0, meridiemKnown: true } : { hour: 0, minute: 0, meridiemKnown: true });

  const range = c.take(new RegExp(`\\b(?:from |between )?${T}\\s*(?:to|-|until|till|and)\\s*${T}(?:\\s*(?:baje|o'?clock))?\\b`));
  if (range && (range[3] || range[6] || /from|between/.test(range[0]) || range[2] || range[5])) {
    let s = clock(range[1], range[2], range[3]);
    let e = clock(range[4], range[5], range[6]);
    if (s && e) {
      // "3 to 4 pm" → meridiem flows to the start; "11 to 1 pm" → 11 am.
      if (!s.meridiemKnown && e.meridiemKnown) {
        const pmCandidate = applyMeridiem(s, e.hour >= 12);
        s = pmCandidate.hour <= e.hour ? pmCandidate : applyMeridiem(s, !(e.hour >= 12));
      }
      if (s.meridiemKnown && !e.meridiemKnown) {
        const same = applyMeridiem(e, s.hour >= 12);
        e = same.hour > s.hour ? same : applyMeridiem(e, !(s.hour >= 12));
      }
      out.start = s;
      out.end = e;
    }
  } else if (range) {
    // Not a time range after all (e.g. bare numbers); put it back.
    c.text = `${c.text} ${range[0]}`.trim();
  }

  if (!out.start) {
    const at = c.take(new RegExp(`\\b(?:at|@|by|around)\\s+(noon|midnight|${T})(?:\\s*(?:baje|o'?clock))?\\b`));
    if (at) out.start = at[1] === 'noon' || at[1] === 'midnight' ? special(at[1]) : clock(at[2], at[3], at[4]) ?? undefined;
  }
  if (!out.start) {
    const bare = c.take(new RegExp(`\\b(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm)\\b`)) ?? c.take(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(?:baje|o'?clock)\b/);
    if (bare) out.start = clock(bare[1], bare[2], bare[3]) ?? undefined;
  }
  if (!out.start) {
    const word = c.take(/\b(?:at )?(noon|midnight)\b/);
    if (word) out.start = special(word[1]);
  }
  if (!out.end) {
    const until = c.take(new RegExp(`\\b(?:until|till|to)\\s+${T}\\b`));
    if (until && (until[3] || until[2])) out.end = clock(until[1], until[2], until[3]) ?? undefined;
    else if (until) c.text = `${c.text} ${until[0]}`.trim();
  }

  const dur = c.take(/\bfor (\d+(?:\.\d+)?|an?|half an?) ?(minutes?|mins?|hours?|hrs?|h)\b/);
  if (dur) {
    const qty = dur[1].startsWith('half') ? 0.5 : dur[1] === 'a' || dur[1] === 'an' ? 1 : Number(dur[1]);
    out.durationMinutes = Math.round(dur[2].startsWith('h') ? qty * 60 : qty);
  }

  // Day-part hints resolve unknown meridiem ("7 in the morning", "shaam 6 baje").
  const morning = c.take(new RegExp(`\\b(${LEXICON.morning.join('|')})\\b`));
  const evening = !morning && c.take(new RegExp(`\\b(${LEXICON.afternoonEvening.filter((w) => w !== 'tonight').join('|')})\\b`));
  if (out.start && !out.start.meridiemKnown && (morning || evening)) out.start = applyMeridiem(out.start, !morning);
  if (out.end && !out.end.meridiemKnown && (morning || evening)) out.end = applyMeridiem(out.end, !morning);
  return out;
}

function nextWeekday(from: DateTime, wd: Weekday, includeToday: boolean): DateTime {
  const target = WEEKDAYS.indexOf(wd) + 1;
  let diff = (target - from.weekday + 7) % 7;
  if (diff === 0 && !includeToday) diff = 7;
  return from.plus({ days: diff });
}

interface DateResult {
  date?: string;
  issue?: ParseIssue;
  range?: { from: DateTime; to: DateTime; label: string };
  tonight?: boolean;
}

function extractDate(c: Cursor, now: DateTime, mode: 'future' | 'query'): DateResult {
  const today = now.startOf('day');
  const iso = (d: DateTime) => d.toISODate()!;

  if (c.take(new RegExp(`\\b(${LEXICON.dayAfterTomorrow.join('|')})\\b`))) return { date: iso(today.plus({ days: 2 })) };
  if (c.take(/\b(tonight|aaj raat)\b/)) return { date: iso(today), tonight: true };
  if (c.take(new RegExp(`\\b(${LEXICON.today.join('|')})\\b`))) return { date: iso(today) };
  if (c.take(new RegExp(`\\b(${LEXICON.tomorrow.join('|')})\\b`))) return { date: iso(today.plus({ days: 1 })) };
  if (c.take(new RegExp(`\\b(${LEXICON.yesterday.join('|')})\\b`))) return { date: iso(today.minus({ days: 1 })) };
  if (c.take(new RegExp(`\\b(${LEXICON.yesterdayOrTomorrow.join('|')})\\b`))) {
    const tomorrow = iso(today.plus({ days: 1 }));
    if (mode === 'future') return { date: tomorrow };
    const yesterday = iso(today.minus({ days: 1 }));
    return {
      issue: {
        kind: 'date',
        question: '"Kal" can mean yesterday or tomorrow. Which day?',
        options: [
          { label: `Yesterday (${yesterday})`, patch: { date: yesterday } },
          { label: `Tomorrow (${tomorrow})`, patch: { date: tomorrow } },
        ],
      },
    };
  }

  const rel = c.take(/\bin (\d+|a|an) (days?|weeks?)\b/);
  if (rel) {
    const n = rel[1] === 'a' || rel[1] === 'an' ? 1 : Number(rel[1]);
    return { date: iso(today.plus(rel[2].startsWith('w') ? { weeks: n } : { days: n })) };
  }

  if (mode === 'query') {
    if (c.take(/\bnext week\b/)) {
      const from = today.startOf('week').plus({ weeks: 1 });
      return { range: { from, to: from.plus({ weeks: 1 }), label: 'next week' } };
    }
    if (c.take(/\bthis week\b/)) return { range: { from: today, to: today.startOf('week').plus({ weeks: 1 }), label: 'this week' } };
  }

  const md = c.take(new RegExp(`\\b(?:on )?(?:the )?(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${MONTH_NAMES})\\b`)) ;
  const dm = md ? null : c.take(new RegExp(`\\b(?:on )?(${MONTH_NAMES}) (\\d{1,2})(?:st|nd|rd|th)?\\b`));
  if (md || dm) {
    const day = Number(md ? md[1] : dm![2]);
    const month = LEXICON.months[md ? md[2] : dm![1]];
    let d = DateTime.fromObject({ year: today.year, month, day }, { zone: now.zone });
    if (!d.isValid) return { issue: { kind: 'date', question: 'That date does not exist. Which day did you mean?' } };
    if (mode === 'future' && d < today) d = d.plus({ years: 1 });
    return { date: iso(d) };
  }

  const wd = c.take(new RegExp(`\\b(next|this|coming|on)?\\s*(${WEEKDAY_NAMES})\\b`));
  if (wd) {
    const code = LEXICON.weekdays[wd[2]];
    const upcoming = nextWeekday(today, code, wd[1] !== 'next');
    if (mode === 'query' && !wd[1]) {
      // "What do I have on Monday" – nearest Monday including today.
      return { date: iso(nextWeekday(today, code, true)) };
    }
    if (wd[1] === 'next' && upcoming.hasSame(today, 'week')) {
      // "next Tuesday" said on a Monday is genuinely ambiguous.
      const later = upcoming.plus({ weeks: 1 });
      return {
        issue: {
          kind: 'date',
          question: `Did you mean ${upcoming.toFormat('ccc d LLL')} or ${later.toFormat('ccc d LLL')}?`,
          options: [
            { label: upcoming.toFormat('ccc d LLL'), patch: { date: iso(upcoming) } },
            { label: later.toFormat('ccc d LLL'), patch: { date: iso(later) } },
          ],
        },
      };
    }
    return { date: iso(upcoming) };
  }
  return {};
}

function extractRecurrence(c: Cursor): RecurrenceRule | undefined {
  if (c.take(/\b(every ?day|daily|roz|har din)\b/)) return { freq: 'daily', interval: 1 };
  if (c.take(/\bevery weekday\b/)) return { freq: 'weekly', interval: 1, byWeekday: ['MO', 'TU', 'WE', 'TH', 'FR'] };
  if (c.take(/\bevery other week\b/)) return { freq: 'weekly', interval: 2 };
  if (c.take(/\b(every month|monthly)\b/)) return { freq: 'monthly', interval: 1 };
  const list = c.take(new RegExp(`\\b(?:every|each|har)\\s+((?:(?:${WEEKDAY_NAMES})s?(?:\\s*(?:and|&)?\\s*)?)+)`));
  if (list) {
    const days = [...list[1].matchAll(new RegExp(`(${WEEKDAY_NAMES})`, 'g'))].map((m) => LEXICON.weekdays[m[1]]);
    const unique = WEEKDAYS.filter((d) => days.includes(d));
    return { freq: 'weekly', interval: 1, byWeekday: unique };
  }
  if (c.take(/\b(every week|weekly)\b/)) return { freq: 'weekly', interval: 1 };
  return undefined;
}

function toTitle(rest: string): string {
  const words = rest.split(' ').filter(Boolean);
  while (words.length && STOP_WORDS.has(words[0])) words.shift();
  while (words.length && STOP_WORDS.has(words[words.length - 1])) words.pop();
  const t = words.join(' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : '';
}

function targetWords(rest: string): string[] {
  return rest.split(' ').filter((w) => w && !STOP_WORDS.has(w) && w.length > 1);
}

function meridiemIssue(field: 'start' | 'end', t: ClockTime, other?: ClockTime): ParseIssue {
  const am = applyMeridiem(t, false);
  const pm = applyMeridiem(t, true);
  const label = `${t.hour}${t.minute ? `:${String(t.minute).padStart(2, '0')}` : ''}`;
  const patch = (x: ClockTime): Partial<ParsedFields> =>
    field === 'start' ? { start: x, ...(other ? { end: other } : {}) } : { end: x };
  return { kind: 'meridiem', question: `Is that ${label} AM or ${label} PM?`, options: [{ label: `${label} AM`, patch: patch(am) }, { label: `${label} PM`, patch: patch(pm) }] };
}

const INTENTS = {
  query: /^(what|what's|whats|show|list|do i have|tell me|kya|aaj kya)\b|\b(my schedule|agenda)\b/,
  complete: /^(?:please )?(?:mark|set)\b.*\b(?:as )?(?:complete|completed|done|finished)\b|^(?:i )?(?:just )?(?:finished|completed|did|done with|wrapped up)\b|\b(ho gaya|ho gayi|khatam)\b/,
  cancel: /^(?:please )?(cancel|delete|remove|drop)\b/,
  reschedule: /^(?:please )?(move|reschedule|push|shift|postpone|change)\b/,
  create: /^(?:please )?(schedule|add|create|book|set up|plan|put|remind me|new)\b/,
};

export function parseCommand(transcript: string, ctx: ParseContext): ParsedCommand {
  const now = DateTime.fromISO(ctx.now, { zone: 'utc' }).setZone(ctx.zone);
  const text = normalize(transcript);
  if (!text) return { intent: 'unknown', transcript, issues: [{ kind: 'unsupported', question: 'I did not catch anything. Try again or type the command.' }] };

  if (INTENTS.query.test(text)) {
    const c = new Cursor(text);
    const d = extractDate(c, now, 'query');
    const issues: ParseIssue[] = d.issue ? [d.issue] : [];
    let from: DateTime = now.startOf('day');
    let to: DateTime = from.plus({ days: 1 });
    let label = 'today';
    if (d.range) ({ from, to, label } = d.range);
    else if (d.date) {
      from = DateTime.fromISO(d.date, { zone: ctx.zone });
      to = from.plus({ days: 1 });
      label = from.hasSame(now, 'day') ? 'today' : from.hasSame(now.plus({ days: 1 }), 'day') ? 'tomorrow' : from.toFormat('cccc d LLL');
    }
    return { intent: 'query', transcript, issues, range: { from: from.toUTC().toISO()!, to: to.toUTC().toISO()!, label } };
  }

  if (INTENTS.complete.test(text)) {
    const c = new Cursor(text);
    c.take(/\b(?:as )?(?:complete|completed|done|finished)\b$/);
    c.take(/^(?:please )?(?:mark|set|i |just |finished|completed|did|done with|wrapped up)+\b/);
    c.take(/\b(ho gaya|ho gayi|khatam)\b/);
    const { start } = extractTimes(c);
    const d = extractDate(c, now, 'query');
    const words = targetWords(c.text.replace(/\b(mark|set|finished|completed|did|done|with|just|wrapped|up)\b/g, ' '));
    const issues: ParseIssue[] = d.issue ? [d.issue] : [];
    if (!words.length && !start) issues.push({ kind: 'target', question: 'Which event did you complete?' });
    return { intent: 'complete', transcript, issues, target: { words, date: d.date, time: start } };
  }

  if (INTENTS.cancel.test(text)) {
    const c = new Cursor(text.replace(INTENTS.cancel, ''));
    const { start } = extractTimes(c);
    const d = extractDate(c, now, 'future');
    const issues: ParseIssue[] = d.issue ? [d.issue] : [];
    const words = targetWords(c.text);
    if (!words.length && !start) issues.push({ kind: 'target', question: 'Which event should be cancelled?' });
    return { intent: 'cancel', transcript, issues, target: { words, date: d.date, time: start } };
  }

  if (INTENTS.reschedule.test(text)) {
    const body = text.replace(INTENTS.reschedule, '').trim();
    // Split "<target> to <new time>" on the last " to " that is followed by a date/time phrase.
    const split = body.match(/^(.*?)\s+(?:to|for|at)\s+((?:\d|noon|midnight|tomorrow|today|next|this|on |the |in \d|day after|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|kal|parso).*)$/);
    const targetText = split ? split[1] : body;
    const whenText = split ? split[2] : '';
    const tc = new Cursor(targetText);
    const tTime = extractTimes(tc).start;
    const tDate = extractDate(tc, now, 'future');
    const wc = new Cursor(whenText);
    const recurrence = extractRecurrence(wc);
    const times = extractTimes(wc);
    if (!times.start) {
      const bare = wc.take(new RegExp(`^${T}$`));
      if (bare) times.start = clock(bare[1], bare[2], bare[3]) ?? undefined;
    }
    const d = extractDate(wc, now, 'future');
    const issues: ParseIssue[] = [];
    if (tDate.issue) issues.push(tDate.issue);
    if (d.issue) issues.push(d.issue);
    const fields: ParsedFields = { date: d.date, start: times.start, end: times.end, durationMinutes: times.durationMinutes, recurrence };
    if (fields.start && !fields.start.meridiemKnown) {
      if (d.tonight) fields.start = applyMeridiem(fields.start, true);
      else issues.push(meridiemIssue('start', fields.start));
    }
    if (!fields.start && !fields.date) issues.push({ kind: 'time', question: 'When should it move to?' });
    const words = targetWords(tc.text);
    if (!words.length && !tTime) issues.push({ kind: 'target', question: 'Which event should be moved?' });
    return { intent: 'reschedule', transcript, issues, target: { words, date: tDate.date, time: tTime }, fields };
  }

  // Create (explicit verb, or anything that contains a time/date).
  const explicit = INTENTS.create.test(text);
  const c = new Cursor(text.replace(INTENTS.create, ''));
  const recurrence = extractRecurrence(c);
  const times = extractTimes(c);
  const d = extractDate(c, now, 'future');
  if (!explicit && !times.start && !d.date && !recurrence) {
    return { intent: 'unknown', transcript, issues: [{ kind: 'unsupported', question: 'Sorry, I can schedule, move, cancel or complete events, or tell you what is planned. Try "Schedule a review tomorrow at 3 PM".' }] };
  }
  c.take(/^(a |an )?(meeting|event|appointment) (called|named|for)\b/);
  const title = toTitle(c.text.replace(/\b(called|named|titled)\b/g, ' '));
  const fields: ParsedFields = { title, date: d.date, start: times.start, end: times.end, durationMinutes: times.durationMinutes, recurrence };
  const issues: ParseIssue[] = [];
  if (d.issue) issues.push(d.issue);
  if (fields.start && !fields.start.meridiemKnown && d.tonight) fields.start = applyMeridiem(fields.start, true);
  if (fields.end && !fields.end.meridiemKnown && fields.start?.meridiemKnown) fields.end = applyMeridiem(fields.end, fields.start.hour >= 12);
  if (fields.start && !fields.start.meridiemKnown) issues.push(meridiemIssue('start', fields.start, fields.end));
  if (!fields.title) issues.push({ kind: 'title', question: 'What should the event be called?' });
  if (!fields.start) issues.push({ kind: 'time', question: 'What time should it start?' });
  if (!fields.date && !recurrence && !d.issue) {
    const t = now.startOf('day');
    issues.push({
      kind: 'date',
      question: 'Which day?',
      options: [
        { label: 'Today', patch: { date: t.toISODate()! } },
        { label: 'Tomorrow', patch: { date: t.plus({ days: 1 }).toISODate()! } },
      ],
    });
  }
  if (recurrence && !fields.date) {
    // First occurrence: today if it matches the rule and its time is still ahead, else the next matching day.
    const s = fields.start;
    const todayOk = !s?.meridiemKnown || now.startOf('day').set({ hour: s.hour, minute: s.minute }) > now;
    const from = todayOk ? now.startOf('day') : now.startOf('day').plus({ days: 1 });
    const first = recurrence.byWeekday?.length
      ? recurrence.byWeekday.map((wd) => nextWeekday(from, wd, true)).sort((a, b) => a.toMillis() - b.toMillis())[0]
      : from;
    fields.date = first.toISODate()!;
  }
  return { intent: 'create', transcript, fields, issues };
}

/** Apply a clarification answer. */
export function applyPatch<T extends { fields?: ParsedFields }>(cmd: T, patch: Partial<ParsedFields>): T {
  return { ...cmd, fields: { ...(cmd.fields ?? {}), ...patch } };
}
