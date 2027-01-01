import { vi } from 'vitest';
import type { SpeechBridge, SpeechEvent, SpeechModelInfo } from '../../shared/bridge.ts';

/**
 * A fake `window.sessionhub.speech`. `start` waits until `ready` resolves it, and `cancel`
 * rejects a start that waits, as the engine does. `emit` sends an event to the listeners.
 */
export function fakeSpeech(models: SpeechModelInfo[] = []) {
  const listeners = new Set<(event: SpeechEvent) => void>();
  let waiting: { resolve: () => void; reject: (error: Error) => void } | null = null;
  const settle = () => {
    const current = waiting;
    waiting = null;
    return current;
  };
  const speech = {
    start: vi.fn(
      (_model: string) =>
        new Promise<void>((resolve, reject) => {
          waiting = { resolve, reject };
        }),
    ),
    pushAudio: vi.fn(),
    stop: vi.fn(async () => {}),
    cancel: vi.fn(async () => {
      settle()?.reject(new Error('The run was cancelled.'));
    }),
    onEvent: (listener: (event: SpeechEvent) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    listModels: vi.fn(async () => models),
    deleteModel: vi.fn(async (model: string) => {
      models = models.filter((info) => info.id !== model);
    }),
    requestMicrophone: vi.fn(async () => true),
    muteOthers: vi.fn(async (_muted: boolean) => {}),
  } satisfies SpeechBridge;
  return {
    speech,
    /** Resolves the start that waits, as the engine does when it takes audio. */
    ready: () => settle()?.resolve(),
    /** Rejects the start that waits. */
    fail: (error: Error) => settle()?.reject(error),
    emit: (event: SpeechEvent) => {
      for (const listener of listeners) listener(event);
    },
  };
}

export type FakeSpeech = ReturnType<typeof fakeSpeech>;
