import { safeIncomingPath } from '@/domain/assistant';

/**
 * Every dayflow:// link (app shortcuts, assistants, other apps) passes through here first.
 * Only a few screens can be opened from outside; see src/domain/assistant.ts.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  return safeIncomingPath(path);
}
