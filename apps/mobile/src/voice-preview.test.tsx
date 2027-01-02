import { act, cleanup, render, screen } from '@testing-library/react';
import { AccessibilityInfo } from 'react-native';
import { afterEach, expect, test, vi } from 'vitest';
import { VoicePreview } from './voice-preview';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test('the voice timer keeps counting when Reduce Motion turns on and off', async () => {
  vi.useFakeTimers();
  vi.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  const listeners = vi.spyOn(AccessibilityInfo, 'addEventListener');
  await act(async () => {
    render(<VoicePreview />);
  });
  const change = listeners.mock.calls.find(([event]) => event === 'reduceMotionChanged')![1];
  const advance = (ms: number) => {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  };
  advance(2000);
  expect(screen.getByText('0:02')).toBeDefined();
  act(() => change(true));
  advance(1000);
  expect(screen.getByText('0:03')).toBeDefined();
  act(() => change(false));
  advance(1000);
  expect(screen.getByText('0:04')).toBeDefined();
});
