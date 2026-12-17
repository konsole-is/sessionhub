export interface Recognizer {
  /** The text of 16 kHz mono samples. */
  decode(samples: Float32Array): Promise<string>;
}

export interface TranscriberDeps {
  recognizer: Recognizer;
}

const SAMPLE_RATE = 16000;
/** The most audio that one decode gets: 30 s. */
export const MAX_DECODE_SAMPLES = 30 * SAMPLE_RATE;
/** How far back from the limit a cut may fall: 15 s. */
const CUT_RANGE = 15 * SAMPLE_RATE;
/** The length of the quiet stretch that a cut looks for: 100 ms. */
const CUT_WINDOW = SAMPLE_RATE / 10;
/** The step between the windows that a cut compares: 10 ms. */
const CUT_STEP = SAMPLE_RATE / 100;

/**
 * Splits a recording into pieces of at most `max` samples, in order, without losing a sample.
 * A recording of `max` samples or fewer stays whole. Each cut falls in the middle of the quietest
 * 100 ms of the last 15 seconds before the limit, so that it lands in a pause.
 */
export function splitForDecode(samples: Float32Array, max = MAX_DECODE_SAMPLES): Float32Array[] {
  const pieces: Float32Array[] = [];
  let start = 0;
  while (samples.length - start > max) {
    const cut = quietestPoint(samples, start + Math.max(0, max - CUT_RANGE), start + max);
    pieces.push(samples.subarray(start, cut));
    start = cut;
  }
  if (samples.length > start) pieces.push(samples.subarray(start));
  return pieces;
}

/** The middle of the quietest window that lies between from and to. */
function quietestPoint(samples: Float32Array, from: number, to: number): number {
  const window = Math.min(CUT_WINDOW, to - from);
  let best = to - Math.floor(window / 2);
  let bestEnergy = Infinity;
  for (let at = from; at + window <= to; at += CUT_STEP) {
    let energy = 0;
    for (let i = at; i < at + window; i++) energy += samples[i]! * samples[i]!;
    if (energy < bestEnergy) {
      bestEnergy = energy;
      best = at + Math.floor(window / 2);
    }
  }
  return Math.max(from + 1, best);
}

/**
 * Turns the audio of one run into text. It keeps the audio, and decodes all of it at `stop`, so
 * the model hears each sentence whole. A recording over 30 seconds is decoded in pieces, one
 * after another.
 */
export class Transcriber {
  private readonly deps: TranscriberDeps;
  private readonly blocks: Float32Array[] = [];
  private received = 0;
  private stopped = false;

  constructor(deps: TranscriberDeps) {
    this.deps = deps;
  }

  /** Takes 16 kHz mono samples. Ignored after `stop`. */
  push(samples: Float32Array): void {
    if (this.stopped) return;
    this.blocks.push(samples);
    this.received += samples.length;
  }

  /**
   * Decodes the recording and resolves with its text: the trimmed texts of its pieces, joined by
   * spaces. Rejects with the error of a decode that failed.
   */
  async stop(): Promise<string> {
    this.stopped = true;
    const audio = new Float32Array(this.received);
    let at = 0;
    for (const block of this.blocks) {
      audio.set(block, at);
      at += block.length;
    }
    this.blocks.length = 0;
    const texts: string[] = [];
    for (const piece of splitForDecode(audio)) texts.push(await this.deps.recognizer.decode(piece));
    return texts
      .map((text) => text.trim())
      .filter(Boolean)
      .join(' ');
  }
}
