// @vitest-environment node
import { EventEmitter } from 'node:events';
import { MessageChannel } from 'node:worker_threads';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { SpeechModelId } from '@sessionhub/protocol';
import { SpeechService, type ToSpeech } from '../main/speech/speech-service.ts';
import { channels, type Bridge, type SpeechEvent } from '../shared/bridge.ts';
import { loadPunctuation, loadRecognizer } from '../speech/sherpa.ts';

const electron = vi.hoisted(() => ({ expose: vi.fn(), invoke: vi.fn() }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    contextBridge: { exposeInMainWorld: electron.expose },
    ipcRenderer: Object.assign(new EventEmitter(), {
      invoke: electron.invoke,
      sendSync: () => null,
    }),
  };
});
vi.mock('../speech/sherpa.ts', () => ({
  loadRecognizer: vi.fn(),
  loadPunctuation: vi.fn(() => null),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.mocked(loadPunctuation).mockReset().mockReturnValue(null);
});

async function setup() {
  const { ipcRenderer } = await import('electron');
  ipcRenderer.removeAllListeners();
  await import('./index.ts');
  const { speech } = electron.expose.mock.calls.at(-1)![1] as Bridge;
  const parent = Object.assign(new EventEmitter(), {
    postMessage: (message: unknown) => child.emit('message', message),
  });
  const child = Object.assign(new EventEmitter(), {
    postMessage: (data: ToSpeech, ports: unknown[] = []) => parent.emit('message', { data, ports }),
    kill: () => true,
  });
  vi.stubGlobal('process', Object.assign(Object.create(process), { parentPort: parent }));
  await import('../speech/worker.ts');
  const service = new SpeechService({
    userData: '/data',
    punctuation: '/punctuation',
    fork: () => child,
    ensureModel: async () => '/model',
    channel: () => {
      const { port1, port2 } = new MessageChannel();
      return {
        page: port1,
        worker: {
          on: (event: string, handler: EventListener) => port2.addEventListener(event, handler),
          start: () => port2.start(),
          close: () => port2.close(),
          postMessage: (data: unknown) => port2.postMessage(data),
        },
      };
    },
  });
  const sender = {
    id: 1,
    isDestroyed: () => false,
    postMessage: (channel: string, id: unknown, ports?: unknown[]) =>
      ipcRenderer.emit(channel, { ports }, id),
    send: (channel: string, ...args: unknown[]) => ipcRenderer.emit(channel, {}, ...args),
  };
  electron.invoke.mockImplementation(async (channel: string, model: SpeechModelId, id: number) => {
    try {
      if (channel === channels.speechStart) await service.start(sender, model, id);
      else if (channel === channels.speechCancel) service.forgetSender(sender.id);
      else throw new Error('unknown channel');
      return { ok: true };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
  const loading = Promise.withResolvers<Awaited<ReturnType<typeof loadRecognizer>>>();
  vi.mocked(loadRecognizer).mockReturnValueOnce(loading.promise);
  const events: SpeechEvent[] = [];
  speech.onEvent((event) => events.push(event));
  async function press(model: SpeechModelId = 'moonshine-base') {
    const started = vi.fn();
    void speech.start(model).then(started, () => {});
    await settle();
    expect(started).toHaveBeenCalledOnce();
  }
  return { speech, loading, events, service, sender, press };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

it('decodes a short press released during load once, in order, and accepts a second run', async ({
  onTestFinished,
}) => {
  const { speech, loading, press, events, service } = await setup();
  onTestFinished(() => service.dispose());
  await press();
  const decode = vi.fn(async () => 'hello');
  speech.pushAudio(new Float32Array([1, 2]));
  speech.pushAudio(new Float32Array([3]));
  await speech.stop();
  expect(events).toEqual([]);
  loading.resolve({ decode });
  await vi.waitFor(() => expect(events).toEqual([{ type: 'final', text: 'hello' }]));
  expect(decode.mock.calls).toEqual([[new Float32Array([1, 2, 3])]]);
  await press();
  speech.pushAudio(new Float32Array([4]));
  await speech.stop();
  await vi.waitFor(() => expect(events).toHaveLength(2));
  expect(decode.mock.calls).toEqual([[new Float32Array([1, 2, 3])], [new Float32Array([4])]]);
});

it('drops cancelled audio and ignores a late error from that run during the next one', async ({
  onTestFinished,
}) => {
  const { speech, loading, press, service, sender, events } = await setup();
  onTestFinished(() => service.dispose());
  await press();
  const first = electron.invoke.mock.calls.at(-1)![2];
  speech.pushAudio(new Float32Array([1]));
  await speech.cancel();
  await press();
  sender.send(channels.speechEvent, { type: 'error', reason: 'engine', message: 'late' }, first);
  speech.pushAudio(new Float32Array([2]));
  await speech.stop();
  const decode = vi.fn(async () => 'second');
  loading.resolve({ decode });
  await vi.waitFor(() => expect(events).toEqual([{ type: 'final', text: 'second' }]));
  expect(decode.mock.calls).toEqual([[new Float32Array([2])]]);
});

it('reports a failed load after release and discards the queued recording', async ({
  onTestFinished,
}) => {
  const { speech, loading, press, service, events } = await setup();
  onTestFinished(() => service.dispose());
  await press();
  speech.pushAudio(new Float32Array([1]));
  await speech.stop();
  loading.reject(new Error('bad model'));
  await settle();
  expect(events).toEqual([{ type: 'error', reason: 'engine', message: 'bad model' }]);
});

it.each([
  ['moonshine-base', 'I want to add a button.'],
  ['parakeet-tdt-0.6b', 'I want to. Add a button.'],
  ['parakeet-ultra', 'I want to. Add a button.'],
] as const)('gives the punctuation of a %s dictation as "%s"', async (model, text) => {
  const { speech, loading, press, events, service } = await setup();
  onTestFinished(() => service.dispose());
  vi.mocked(loadPunctuation).mockReturnValueOnce((words) => `${words}.`);
  await press(model);
  speech.pushAudio(new Float32Array([1]));
  await speech.stop();
  loading.resolve({ decode: async () => 'I want to. Add a button.' });
  await vi.waitFor(() => expect(events).toEqual([{ type: 'final', text }]));
});
