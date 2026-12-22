import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { levelOf, openRecorder } from './recorder.ts';

// Stand-ins for the Web Audio objects, which jsdom lacks. No test records real audio.
class FakeContext {
  static last: FakeContext | null = null;
  readonly options: unknown;
  closed = false;
  audioWorklet = { addModule: vi.fn(async () => {}) };
  constructor(options: unknown) {
    this.options = options;
    FakeContext.last = this;
  }
  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }
  close() {
    this.closed = true;
    return Promise.resolve();
  }
}

class FakeNode {
  static last: FakeNode | null = null;
  port = {
    onmessage: null as ((event: { data: Float32Array | null }) => void) | null,
    postMessage: vi.fn(),
  };
  constructor() {
    FakeNode.last = this;
  }
  disconnect() {}
}

const track = () => ({ stop: vi.fn() });
const media = (tracks = [track(), track()]) => ({
  tracks,
  getUserMedia: vi.fn(async () => ({ getTracks: () => tracks }) as unknown as MediaStream),
});

beforeEach(() => {
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('AudioWorkletNode', FakeNode);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('openRecorder', () => {
  it('records at 16 kHz', async () => {
    await openRecorder(vi.fn(), vi.fn(), media());
    expect(FakeContext.last!.options).toEqual({ sampleRate: 16000 });
  });

  it('gives the samples of the worklet and their level', async () => {
    const onSamples = vi.fn();
    const onLevel = vi.fn();
    await openRecorder(onSamples, onLevel, media());
    const samples = new Float32Array([0.5, -0.5]);
    FakeNode.last!.port.onmessage!({ data: samples });
    expect(onSamples).toHaveBeenCalledWith(samples);
    expect(onLevel).toHaveBeenCalledWith(levelOf(samples));
  });

  it('stops every track and closes the context on close', async () => {
    const devices = media();
    const recorder = await openRecorder(vi.fn(), vi.fn(), devices);
    recorder.close();
    for (const each of devices.tracks) expect(each.stop).toHaveBeenCalled();
    expect(FakeContext.last!.closed).toBe(true);
  });

  it('stops the microphone and drains the final partial block before reporting the end', async () => {
    const devices = media();
    const received: (number | string)[] = [];
    const recorder = await openRecorder((samples) => received.push(...samples), vi.fn(), devices);
    const port = FakeNode.last!.port;
    port.onmessage!({ data: new Float32Array([1]) });
    recorder.close(() => received.push('end'));
    for (const each of devices.tracks) expect(each.stop).toHaveBeenCalledOnce();
    expect(port.postMessage).toHaveBeenCalledWith('stop');
    port.onmessage!({ data: new Float32Array([2]) });
    port.onmessage!({ data: null });
    expect(received).toEqual([1, 2, 'end']);
    expect(FakeContext.last!.closed).toBe(true);
  });

  it('releases the context when the worklet never answers', async () => {
    vi.useFakeTimers();
    const recorder = await openRecorder(vi.fn(), vi.fn(), media());
    const drained = vi.fn();
    recorder.close(drained);
    vi.advanceTimersByTime(1000);
    expect(FakeContext.last!.closed).toBe(true);
    expect(drained).toHaveBeenCalledOnce();
  });

  it('cancels the drain on a second close without a callback', async () => {
    vi.useFakeTimers();
    const recorder = await openRecorder(vi.fn(), vi.fn(), media());
    const drained = vi.fn();
    recorder.close(drained);
    recorder.close();
    expect(FakeContext.last!.closed).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(drained).not.toHaveBeenCalled();
  });

  it('gives no samples after close', async () => {
    const onSamples = vi.fn();
    const recorder = await openRecorder(onSamples, vi.fn(), media());
    const port = FakeNode.last!.port;
    recorder.close();
    port.onmessage?.({ data: new Float32Array(4) });
    expect(onSamples).not.toHaveBeenCalled();
  });

  it('passes an error of getUserMedia through with its name', async () => {
    const devices = {
      getUserMedia: vi.fn(async () => {
        throw new DOMException('Requested device not found', 'NotFoundError');
      }),
    };
    await expect(openRecorder(vi.fn(), vi.fn(), devices)).rejects.toMatchObject({
      name: 'NotFoundError',
    });
  });

  it('stops the tracks when the worklet does not load', async () => {
    const devices = media();
    vi.stubGlobal(
      'AudioContext',
      class extends FakeContext {
        override audioWorklet = { addModule: vi.fn(() => Promise.reject(new Error('blocked'))) };
      },
    );
    await expect(openRecorder(vi.fn(), vi.fn(), devices)).rejects.toThrow('blocked');
    for (const each of devices.tracks) expect(each.stop).toHaveBeenCalled();
    expect(FakeContext.last!.closed).toBe(true);
  });

  it('stops tracks when creating the audio context fails', async () => {
    const devices = media();
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          throw new Error('device lost');
        }
      },
    );
    await expect(openRecorder(vi.fn(), vi.fn(), devices)).rejects.toThrow('device lost');
    for (const each of devices.tracks) expect(each.stop).toHaveBeenCalledOnce();
  });

  it('releases the microphone as soon as the engine fails during worklet setup', async () => {
    const devices = media();
    const waiting = Promise.withResolvers<void>();
    const abort = new AbortController();
    vi.stubGlobal(
      'AudioContext',
      class extends FakeContext {
        override audioWorklet = { addModule: vi.fn(() => waiting.promise) };
      },
    );
    const started = openRecorder(vi.fn(), vi.fn(), devices, abort.signal);
    await Promise.resolve();
    abort.abort();
    for (const each of devices.tracks) expect(each.stop).toHaveBeenCalledOnce();
    expect(FakeContext.last!.closed).toBe(true);
    waiting.resolve();
    await expect(started).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('releases the microphone and context when creating the node fails', async () => {
    const devices = media();
    vi.stubGlobal(
      'AudioWorkletNode',
      class {
        constructor() {
          throw new Error('node failed');
        }
      },
    );
    await expect(openRecorder(vi.fn(), vi.fn(), devices)).rejects.toThrow('node failed');
    for (const each of devices.tracks) expect(each.stop).toHaveBeenCalledOnce();
    expect(FakeContext.last!.closed).toBe(true);
  });
});

it('keeps samples left over from a worklet block and posts the end after them', async () => {
  const sent: (Float32Array | null)[] = [];
  const port = {
    onmessage: null as ((event: { data: string }) => void) | null,
    postMessage: (data: Float32Array | null) => sent.push(data),
  };
  vi.stubGlobal(
    'AudioWorkletProcessor',
    class {
      port = port;
    },
  );
  vi.stubGlobal('sampleRate', 16000);
  const register = vi.fn();
  vi.stubGlobal('registerProcessor', register);
  await import('./recorder-worklet.ts');
  const Processor = register.mock.calls[0]![1];
  const processor = new Processor();
  const samples = new Float32Array(810).fill(1);
  samples.fill(2, 800);
  processor.process([[samples]]);
  port.onmessage?.({ data: 'stop' });
  expect(sent).toEqual([new Float32Array(800).fill(1), new Float32Array(10).fill(2), null]);
});

describe('levelOf', () => {
  it('is 0 for silence and for no samples', () => {
    expect(levelOf(new Float32Array(8))).toBe(0);
    expect(levelOf(new Float32Array(0))).toBe(0);
  });

  it('grows with the loudness and stays at most 1', () => {
    const quiet = levelOf(new Float32Array(8).fill(0.01));
    const loud = levelOf(new Float32Array(8).fill(0.2));
    expect(quiet).toBeGreaterThan(0);
    expect(loud).toBeGreaterThan(quiet);
    expect(levelOf(new Float32Array(8).fill(1))).toBe(1);
  });
});
