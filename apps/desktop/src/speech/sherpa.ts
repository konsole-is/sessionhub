import { join } from 'node:path';
import type { SpeechModelId } from '@sessionhub/protocol';
import sherpa from 'sherpa-onnx-node';
import { recognizerConfig, VAD_FILE } from '../main/speech/models.ts';
import type { Recognizer, Segmenter } from './transcriber.ts';

const SAMPLE_RATE = 16000;
/** The VAD takes audio in windows of this many samples. */
const WINDOW = 512;
/** The audio before the start of speech that an open piece keeps: 0.5 s. */
const LEAD_IN = SAMPLE_RATE / 2;

/** Loads the model whose files are in the folder dir. */
export async function loadRecognizer(dir: string, model: SpeechModelId): Promise<Recognizer> {
  const recognizer = await sherpa.OfflineRecognizer.createAsync(recognizerConfig(dir, model));
  return {
    async decode(samples) {
      const stream = recognizer.createStream();
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
      return (await recognizer.decodeAsync(stream)).text;
    },
  };
}

/**
 * The silero VAD of the model folder dir. A piece closes after half a second of silence, or
 * after 20 seconds of speech.
 */
export function createSegmenter(dir: string): Segmenter {
  const vad = new sherpa.Vad(
    {
      sileroVad: {
        model: join(dir, VAD_FILE.name),
        threshold: 0.5,
        minSilenceDuration: 0.5,
        minSpeechDuration: 0.25,
        windowSize: WINDOW,
        maxSpeechDuration: 20,
      },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: false,
    },
    // Seconds of audio that the VAD holds. A run never leaves this much unread.
    60,
  );
  // The samples after the end of the last closed piece, and the index of the first of them.
  let tail = new Float32Array(0);
  let tailStart = 0;
  // Samples that do not yet fill a window of the VAD.
  let rest = new Float32Array(0);

  const append = (a: Float32Array, b: Float32Array) => {
    const joined = new Float32Array(a.length + b.length);
    joined.set(a);
    joined.set(b, a.length);
    return joined;
  };
  const dropBefore = (index: number) => {
    if (index <= tailStart) return;
    tail = tail.slice(Math.min(index - tailStart, tail.length));
    tailStart = index;
  };
  const drain = () => {
    const pieces: Float32Array[] = [];
    while (!vad.isEmpty()) {
      const segment = vad.front(false);
      vad.pop();
      pieces.push(Float32Array.from(segment.samples));
      dropBefore(segment.start + segment.samples.length);
    }
    return pieces;
  };

  return {
    accept(samples) {
      tail = append(tail, samples);
      rest = append(rest, samples);
      let at = 0;
      for (; at + WINDOW <= rest.length; at += WINDOW)
        vad.acceptWaveform(rest.subarray(at, at + WINDOW));
      rest = rest.slice(at);
      const pieces = drain();
      if (!vad.isDetected()) dropBefore(tailStart + tail.length - LEAD_IN);
      return pieces;
    },
    open: () => (vad.isDetected() ? tail.slice() : new Float32Array(0)),
    flush() {
      if (rest.length > 0) vad.acceptWaveform(rest);
      rest = new Float32Array(0);
      vad.flush();
      return drain();
    },
    reset() {
      vad.reset();
      tail = new Float32Array(0);
      tailStart = 0;
      rest = new Float32Array(0);
    },
  };
}
