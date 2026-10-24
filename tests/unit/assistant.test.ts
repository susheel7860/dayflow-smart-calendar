import { MAX_ASSISTANT_TEXT, safeIncomingPath, sanitizeAssistantText } from '@/domain/assistant';

describe('assistant text from outside the app', () => {
  it('keeps normal requests', () => {
    expect(sanitizeAssistantText('  Schedule gym   tomorrow at 7 AM ')).toBe('Schedule gym tomorrow at 7 AM');
    expect(sanitizeAssistantText('कल 7 बजे जिम')).toBe('कल 7 बजे जिम');
  });

  it('strips control, zero-width and bidi-override characters', () => {
    expect(sanitizeAssistantText('Gym\u0000 at\u0007 7\nAM')).toBe('Gym at 7 AM');
    expect(sanitizeAssistantText('Pay ‮eert‬ bill')).toBe('Pay eert bill');
    expect(sanitizeAssistantText('a​b﻿c')).toBe('a b c');
  });

  it('rejects empty and non-string input', () => {
    for (const v of [undefined, null, 42, {}, ['x'], '', '   ', '​‮']) expect(sanitizeAssistantText(v)).toBeNull();
  });

  it('caps the length without splitting characters', () => {
    const long = '😀'.repeat(MAX_ASSISTANT_TEXT + 50);
    const out = sanitizeAssistantText(long)!;
    expect(Array.from(out)).toHaveLength(MAX_ASSISTANT_TEXT);
    expect(out).toBe('😀'.repeat(MAX_ASSISTANT_TEXT));
  });
});

describe('incoming links', () => {
  it('opens the allowed screens', () => {
    expect(safeIncomingPath('dayflow://')).toBe('/');
    expect(safeIncomingPath('dayflow://event/new')).toBe('/event/new');
    expect(safeIncomingPath('dayflow:///calendar/')).toBe('/calendar');
    expect(safeIncomingPath('/voice')).toBe('/voice');
    expect(safeIncomingPath('DAYFLOW://voice')).toBe('/voice');
  });

  it('passes only cleaned text to the voice screen', () => {
    expect(safeIncomingPath('dayflow://voice?text=Lunch%20tomorrow%20at%201%20PM')).toBe('/voice?text=Lunch%20tomorrow%20at%201%20PM');
    expect(safeIncomingPath('dayflow://voice?text=Lunch+at+1+PM&other=x#frag')).toBe('/voice?text=Lunch%20at%201%20PM');
    expect(safeIncomingPath('/voice?foo=1&text=%E2%80%AEevil%0A')).toBe('/voice?text=evil');
    expect(safeIncomingPath('dayflow://voice?text=%E0%A4%A')).toBe('/voice'); // malformed encoding
    expect(safeIncomingPath('dayflow://voice?text')).toBe('/voice');
    expect(safeIncomingPath('dayflow://event/new?text=x')).toBe('/event/new');
  });

  it('never lets outside links reach internal screens', () => {
    for (const p of [
      'dayflow://settings', 'dayflow://event/abc', 'dayflow://event/edit/abc', 'dayflow://integrations',
      'dayflow://onboarding', 'dayflow://sign-in', 'dayflow://voice/../settings', 'dayflow://../../settings',
      'https://evil.example/voice', 'javascript:alert(1)', 'intent://voice#Intent;end', '', '   ',
    ]) expect(safeIncomingPath(p)).toBe('/');
    expect(safeIncomingPath(undefined)).toBe('/');
    expect(safeIncomingPath(42)).toBe('/');
  });
});
