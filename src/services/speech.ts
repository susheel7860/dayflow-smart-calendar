import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { useCallback, useState } from 'react';

/**
 * Speech-to-text via the platform recognizer (Apple Speech / Android SpeechRecognizer).
 * Audio is never saved (persist: false). On-device recognition is used when the
 * device supports it; otherwise the OS speech service (Apple/Google) processes audio.
 */
export type SpeechState = 'idle' | 'starting' | 'listening' | 'processing' | 'error';

export function useSpeech(lang = 'en-US', onFinal?: (text: string) => void) {
  const [state, setState] = useState<SpeechState>('idle');
  const [transcript, setTranscript] = useState('');
  const [final, setFinal] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useSpeechRecognitionEvent('start', () => setState('listening'));
  useSpeechRecognitionEvent('end', () => setState((s) => (s === 'error' ? s : 'idle')));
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
      ExpoSpeechRecognitionModule.start({
        lang,
        interimResults: true,
        continuous: false,
        maxAlternatives: 1,
        requiresOnDeviceRecognition: ExpoSpeechRecognitionModule.supportsOnDeviceRecognition(),
        addsPunctuation: false,
        contextualStrings: ['schedule', 'reschedule', 'cancel', 'tomorrow', 'next week', 'every Monday'],
        recordingOptions: { persist: false },
      });
    } catch {
      setError('Could not start listening. Type the command instead.');
      setState('error');
    }
  }, [lang]);

  const stop = useCallback(() => ExpoSpeechRecognitionModule.stop(), []);
  const cancel = useCallback(() => {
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

function messageFor(code: string): string {
  switch (code) {
    case 'no-speech':
    case 'speech-timeout':
      return "I didn't hear anything. Try again or type the command.";
    case 'not-allowed':
      return 'Microphone or speech permission is off.';
    case 'network':
      return 'Speech service needs a connection on this device. Type the command instead.';
    case 'language-not-supported':
      return 'This language is not supported by the speech service.';
    case 'busy':
      return 'The microphone is busy. Try again in a moment.';
    default:
      return 'Speech recognition failed. Type the command instead.';
  }
}
