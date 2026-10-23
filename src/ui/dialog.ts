import { Alert, Platform, type AlertButton } from 'react-native';

/**
 * Alert.alert on iOS/Android. React Native Web's Alert is a no-op, so the browser
 * preview falls back to window.confirm/alert (one confirm per action button, in order).
 */
export function ask(title: string, message?: string, buttons?: AlertButton[]): void {
  if (Platform.OS !== 'web') {
    Alert.alert(title, message, buttons);
    return;
  }
  const actions = (buttons ?? []).filter((b) => b.style !== 'cancel');
  if (!actions.length) {
    window.alert([title, message].filter(Boolean).join('\n\n'));
    return;
  }
  for (const b of actions) {
    const prompt = actions.length > 1 ? `${title}\n\n${message ?? ''}\n\nChoose: ${b.text}?` : `${title}\n\n${message ?? ''}`;
    if (window.confirm(prompt.trim())) {
      b.onPress?.();
      return;
    }
  }
  (buttons ?? []).find((b) => b.style === 'cancel')?.onPress?.();
}
