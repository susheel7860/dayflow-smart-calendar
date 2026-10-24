/**
 * Input from outside the app (Siri, app shortcuts, dayflow:// links from any other app) is
 * untrusted. It may only open a few screens, and text may only pre-fill the voice review
 * screen, where every change still needs the user's explicit confirmation.
 */

export const MAX_ASSISTANT_TEXT = 300;

/** Screens another app may open. Everything else (edit, delete, settings, account) is internal-only. */
const EXTERNAL_PATHS = new Set(['/', '/voice', '/event/new', '/calendar']);

/**
 * Cleans text handed to the app by an assistant or link: strips control and bidi-override
 * characters (which can disguise what a command says), collapses whitespace and caps the length.
 * Returns null when nothing usable is left.
 */
export function sanitizeAssistantText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw
    .normalize('NFC')
    // C0/C1 controls, zero-width characters, bidi embeddings/overrides/isolates, BOM.
    .replace(/[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;
  return Array.from(clean).slice(0, MAX_ASSISTANT_TEXT).join('').trim();
}

/**
 * Maps an incoming system URL/path to a safe in-app path. Unknown or malformed input goes to
 * Today. Only a cleaned `text` query parameter survives, and only for the voice screen.
 */
export function safeIncomingPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  // Parsed by hand: React Native's URL implementation differs from Node's.
  let rest = raw.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(rest);
  if (scheme) {
    if (scheme[1].toLowerCase() !== 'dayflow') return '/';
    rest = rest.slice(scheme[0].length);
  }
  const [beforeHash] = rest.split('#');
  const q = beforeHash.indexOf('?');
  const pathPart = q === -1 ? beforeHash : beforeHash.slice(0, q);
  const query = q === -1 ? '' : beforeHash.slice(q + 1);
  const path = `/${pathPart.split('/').filter(Boolean).join('/')}`;
  if (!EXTERNAL_PATHS.has(path)) return '/';
  if (path !== '/voice') return path;
  const text = sanitizeAssistantText(queryParam(query, 'text'));
  return text ? `/voice?text=${encodeURIComponent(text)}` : '/voice';
}

function queryParam(query: string, name: string): string | null {
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    if ((eq === -1 ? pair : pair.slice(0, eq)) !== name) continue;
    if (eq === -1) return null;
    try {
      return decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' '));
    } catch {
      return null; // malformed percent-encoding
    }
  }
  return null;
}
