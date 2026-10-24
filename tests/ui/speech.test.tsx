/**
 * Voice start-up on phones whose offline speech pack is missing (Android error 13).
 */
import { act, renderHook } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { speech } from './mocks';
import { onDeviceReady, useSpeech } from '@/services/speech';

const os = Platform.OS;
beforeEach(() => {
  Object.assign(speech, { starts: [], installed: ['en-US'], failOnDevice: false });
  Platform.OS = 'android';
});
afterAll(() => {
  Platform.OS = os;
});

test('uses on-device recognition only when the language pack is installed', async () => {
  expect(await onDeviceReady('en-US')).toBe(true);
  speech.installed = [];
  expect(await onDeviceReady('en-US')).toBe(false);
  speech.installed = ['en_US'];
  expect(await onDeviceReady('en-US')).toBe(true);
});

test('starts online when the offline pack is not downloaded', async () => {
  speech.installed = [];
  const { result } = await renderHook(() => useSpeech('en-US'));
  await act(() => result.current.start());
  expect(speech.starts.map((o) => o.requiresOnDeviceRecognition)).toEqual([false]);
  expect(result.current.state).toBe('listening');
  expect(result.current.error).toBeNull();
});

test('falls back to online once if on-device start reports a missing pack', async () => {
  speech.failOnDevice = true;
  const { result } = await renderHook(() => useSpeech('en-US'));
  await act(() => result.current.start());
  expect(speech.starts.map((o) => o.requiresOnDeviceRecognition)).toEqual([true, false]);
  expect(result.current.state).toBe('listening');
  expect(result.current.error).toBeNull();
});

test('never saves audio', async () => {
  const { result } = await renderHook(() => useSpeech('en-US'));
  await act(() => result.current.start());
  expect(speech.starts[0].recordingOptions).toEqual({ persist: false });
});
