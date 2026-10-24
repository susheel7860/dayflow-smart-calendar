import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, StyleSheet, View } from 'react-native';

import { authenticate, LOCK_AFTER_MS } from '../services/app-lock';
import { useApp } from '../state/app-store';
import { Button, Text } from '../ui/components';
import { space, useTheme } from '../ui/theme';

/**
 * When App lock is on, covers the app until the user authenticates. Also hides content in the
 * app switcher while DayFlow is not in the foreground. Navigation underneath keeps its state.
 */
export function AppLockGate({ children }: { children: ReactNode }) {
  const { c } = useTheme();
  const enabled = useApp((s) => !!s.prefs?.appLock);
  const locked = useApp((s) => s.locked);
  const [appState, setAppState] = useState(AppState.currentState);
  const leftAt = useRef<number | null>(null);
  const prompting = useRef(false);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      setAppState(st);
      const app = useApp.getState();
      if (st === 'background') leftAt.current = Date.now();
      if (st === 'active') {
        if (app.prefs?.appLock && leftAt.current !== null && Date.now() - leftAt.current >= LOCK_AFTER_MS) app.setLocked(true);
        leftAt.current = null;
      }
    });
    return () => sub.remove();
  }, []);

  async function unlock() {
    if (prompting.current) return;
    prompting.current = true;
    try {
      // 'unavailable': the phone has no screen lock any more, so there is nothing stronger to check.
      if ((await authenticate('Unlock DayFlow')) !== 'cancelled') useApp.getState().setLocked(false);
    } finally {
      prompting.current = false;
    }
  }

  // AppState can report 'unknown' at cold start, so only an explicit background/inactive counts as hidden.
  const inForeground = appState !== 'background' && appState !== 'inactive';

  // Ask automatically once per lock; after a cancel the Unlock button retries. (Face ID and the
  // PIN screen briefly take the app out of the foreground, so re-asking on every return would loop.)
  const autoAsked = useRef(false);
  useEffect(() => {
    if (!locked) autoAsked.current = false;
    else if (inForeground && !autoAsked.current) {
      autoAsked.current = true;
      void unlock();
    }
  }, [locked, inForeground]);

  const covered = enabled && (locked || !inForeground);
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={covered}>
        {children}
      </View>
      {covered ? (
        <View accessibilityViewIsModal style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', gap: space.lg, padding: space.xl }]}>
          <View style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="lock-closed" size={40} color={c.accent} />
          </View>
          <Text variant="title2" accessibilityRole="header">DayFlow is locked</Text>
          {locked ? (
            <>
              <Text muted style={{ textAlign: 'center' }}>Use your fingerprint, face or phone PIN to continue.</Text>
              <Button title="Unlock" icon="finger-print" onPress={() => void unlock()} style={{ alignSelf: 'stretch' }} testID="unlock" />
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
