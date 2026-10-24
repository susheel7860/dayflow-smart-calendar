import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { useCallback, useRef, useState } from 'react';
import { Platform } from 'react-native';

/**
 * Speech-to-text via the platform recognizer (Apple Speech / Android SpeechRecognizer).
 * Audio is never saved (persist: false). On-device recognition is used when the
 * device supports it and the language is installed; otherwise the OS speech service
 * (Apple/Google) processes audio.
 */
export type SpeechState = 'idle' | 'starting' | 'listening' | 'processing' | 'error';

export function useSpeech(lang = 'en-US', onFinal?: (text: string) => void) {
  const [state, setState] = useState<SpeechState>('idle');
  const [transcript, setTranscript] = useState('');
  const [final, setFinal] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Set when on-device recognition failed for a missing language pack; 'end' then restarts online.
  const retryOnline = useRef(false);
  const onDeviceRef = useRef(false);

  const begin = useCallback((onDevice: boolean) => {
    ExpoSpeechRecognitionModule.start({
      lang,
      interimResults: true,
      continuous: false,
      maxAlternatives: 1,
      requiresOnDeviceRecognition: onDevice,
      addsPunctuation: false,
      contextualStrings: ['schedule', 'reschedule', 'cancel', 'tomorrow', 'next week', 'every Monday'],
      recordingOptions: { persist: false },
    });
  }, [lang]);

  useSpeechRecognitionEvent('start', () => setState('listening'));
  useSpeechRecognitionEvent('end', () => {
    if (retryOnline.current) {
      retryOnline.current = false;
      begin(false);
      return;
    }
    setState((s) => (s === 'error' ? s : 'idle'));
  });
  useSpeechRecognitionEvent('result', (e) => {
    const text = e.results[0]?.transcript ?? '';
    setTranscript(text);
    if (e.isFinal) {
      setFinal(text);
      setState('processing');
      onFinal?.(text);
    }
  });
  useSpeechRecognitionEvent('error', (e) => {
    if (e.error === 'aborted') return;
    if (e.error === 'language-not-supported' && onDeviceRef.current) {
      // Android reports a supported but not-downloaded offline pack this way (code 13).
      onDeviceRef.current = false;
      retryOnline.current = true;
      return;
    }
    setError(messageFor(e.error));
    setState('error');
  });

  const start = useCallback(async () => {
    setError(null);
    setFinal(null);
    setTranscript('');
    setState('starting');
    try {
      const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!perm.granted) {
        setError('Microphone permission is off. You can type the command instead, or enable it in Settings.');
        setState('error');
        return;
      }
      if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
        setError('Speech recognition is not available on this device. Type the command instead.');
        setState('error');
        return;
      }
      retryOnline.current = false;
      onDeviceRef.current = await onDeviceReady(lang);
      begin(onDeviceRef.current);
    } catch {
      setError('Could not start listening. Type the command instead.');
      setState('error');
    }
  }, [lang, begin]);

  const stop = useCallback(() => ExpoSpeechRecognitionModule.stop(), []);
  const cancel = useCallback(() => {
    retryOnline.current = false;
    ExpoSpeechRecognitionModule.abort();
    setState('idle');
  }, []);
  const reset = useCallback(() => {
    setFinal(null);
    setTranscript('');
    setError(null);
    setState('idle');
  }, []);

  return { state, transcript, final, error, start, stop, cancel, reset };
}

/**
 * On-device only when the offline model for `lang` is installed. Android phones often
 * support on-device recognition without having the language pack downloaded.
 */
export async function onDeviceReady(lang: string): Promise<boolean> {
  if (!ExpoSpeechRecognitionModule.supportsOnDeviceRecognition()) return false;
  if (Platform.OS !== 'android') return true;
  try {
    const { installedLocales } = await ExpoSpeechRecognitionModule.getSupportedLocales({});
    const want = lang.toLowerCase().replace('_', '-');
    return installedLocales.some((l) => l.toLowerCase().replace('_', '-') === want);
  } catch {
    return false;
  }
}

function messageFor(code: string): string {
  switch (code) {
    case 'no-speech':
    case 'speech-timeout':
      return "I didn't hear anything. Try again or type the command.";
    case 'not-allowed':
      return 'Microphone or speech permission is off.';
    case 'network':
      return 'Voice needs an internet connection on this phone. Type the command instead.';
    case 'language-not-supported':
      return 'This language is not supported by the speech service.';
    case 'busy':
      return 'The microphone is busy. Try again in a moment.';
    default:
      return 'Speech recognition failed. Type the command instead.';
  }
}
