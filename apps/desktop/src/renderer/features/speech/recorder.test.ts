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
  port = { onmessage: null as ((event: { data: Float32Array }) => void) | null };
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
afterEach(() => vi.unstubAllGlobals());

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
