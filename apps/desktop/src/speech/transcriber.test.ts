// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MAX_DECODE_SAMPLES, splitForDecode, Transcriber, type Recognizer } from './transcriber.ts';

const SAMPLE_RATE = 16000;

/** A recognizer that answers each decode with the next text, and records what it got. */
function fakeRecognizer(texts: string[] = []) {
  const calls: Float32Array[] = [];
  const recognizer: Recognizer = {
    decode: async (samples) => {
      calls.push(samples);
      return texts.shift() ?? '';
    },
  };
  return { recognizer, calls };
}

const samples = (count: number, value = 0.1) => new Float32Array(count).fill(value);

/** Noise of the given length, with silence from `quietFrom` for `quietLength` samples. */
function noiseWithPause(length: number, quietFrom: number, quietLength: number) {
  const audio = new Float32Array(length);
  for (let i = 0; i < length; i++) audio[i] = i % 2 === 0 ? 0.3 : -0.3;
  audio.fill(0, quietFrom, quietFrom + quietLength);
  return audio;
}

describe('splitForDecode', () => {
  it('gives no piece for no samples', () => {
    expect(splitForDecode(new Float32Array(0))).toEqual([]);
  });

  it('keeps a recording of exactly 30 seconds in one piece', () => {
    expect(MAX_DECODE_SAMPLES).toBe(30 * SAMPLE_RATE);
    const pieces = splitForDecode(samples(MAX_DECODE_SAMPLES));
    expect(pieces.map((piece) => piece.length)).toEqual([MAX_DECODE_SAMPLES]);
  });

  it('splits a recording one sample over 30 seconds into two pieces that hold every sample', () => {
    const pieces = splitForDecode(samples(MAX_DECODE_SAMPLES + 1));
    expect(pieces).toHaveLength(2);
    expect(pieces.reduce((sum, piece) => sum + piece.length, 0)).toBe(MAX_DECODE_SAMPLES + 1);
  });

  it('keeps every piece within the limit and the samples in their order', () => {
    const audio = Float32Array.from({ length: 100 * SAMPLE_RATE }, (_, i) => i);
    const pieces = splitForDecode(audio);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(MAX_DECODE_SAMPLES);
    const joined = pieces.flatMap((piece) => Array.from(piece));
    expect(joined).toEqual(Array.from(audio));
  });

  it('cuts inside the quietest moment of the last 15 seconds of a piece', () => {
    const quietFrom = 20 * SAMPLE_RATE;
    const quietLength = SAMPLE_RATE / 5;
    const pieces = splitForDecode(noiseWithPause(40 * SAMPLE_RATE, quietFrom, quietLength));
    const cut = pieces[0]!.length;
    expect(cut).toBeGreaterThanOrEqual(quietFrom);
    expect(cut).toBeLessThanOrEqual(quietFrom + quietLength);
  });
});

describe('Transcriber', () => {
  it('decodes nothing before stop', () => {
    const { recognizer, calls } = fakeRecognizer();
    const transcriber = new Transcriber({ recognizer });
    transcriber.push(samples(SAMPLE_RATE * 5));
    expect(calls).toHaveLength(0);
  });

  it('decodes the whole recording once at stop, in the order it came', async () => {
    const { recognizer, calls } = fakeRecognizer(['hello there']);
    const transcriber = new Transcriber({ recognizer });
    transcriber.push(Float32Array.of(1, 2));
    transcriber.push(Float32Array.of(3));
    await expect(transcriber.stop()).resolves.toBe('hello there');
    expect(calls.map((call) => Array.from(call))).toEqual([[1, 2, 3]]);
  });

  it('trims the texts of the pieces of a long recording and joins them with one space', async () => {
    const { recognizer, calls } = fakeRecognizer([' first part ', '', 'second part ']);
    const transcriber = new Transcriber({ recognizer });
    transcriber.push(samples(MAX_DECODE_SAMPLES * 2 + 1));
    await expect(transcriber.stop()).resolves.toBe('first part second part');
    expect(calls).toHaveLength(3);
  });

  it('gives an empty text and decodes nothing when no audio came', async () => {
    const { recognizer, calls } = fakeRecognizer(['never']);
    await expect(new Transcriber({ recognizer }).stop()).resolves.toBe('');
    expect(calls).toHaveLength(0);
  });

  it('ignores audio after stop', async () => {
    const { recognizer, calls } = fakeRecognizer(['done']);
    const transcriber = new Transcriber({ recognizer });
    transcriber.push(Float32Array.of(1));
    const text = transcriber.stop();
    transcriber.push(Float32Array.of(2));
    await text;
    expect(calls.map((call) => Array.from(call))).toEqual([[1]]);
  });

  it('rejects stop with the error of a failed decode', async () => {
    const recognizer: Recognizer = { decode: () => Promise.reject(new Error('model broke')) };
    const transcriber = new Transcriber({ recognizer });
    transcriber.push(samples(10));
    await expect(transcriber.stop()).rejects.toThrow('model broke');
  });
});
