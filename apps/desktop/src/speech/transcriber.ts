export interface Recognizer {
  /** The text of 16 kHz mono samples. */
  decode(samples: Float32Array): Promise<string>;
}

/** Cuts audio into pieces of speech at pauses. */
export interface Segmenter {
  /** Takes new samples and returns the pieces that closed. */
  accept(samples: Float32Array): Float32Array[];
  /** The samples of the piece that is open, or none when no speech is open. */
  open(): Float32Array;
  /** Closes what is left and returns it as pieces. */
  flush(): Float32Array[];
  reset(): void;
}

export interface TranscriberDeps {
  recognizer: Recognizer;
  segmenter: Segmenter;
  /** Milliseconds. */
  now: () => number;
  /** The text so far of the run. Not called once `stop` was called. */
  onPartial: (text: string) => void;
}

const SAMPLE_RATE = 16000;
/** The least time between the starts of two partial decodes. */
const PARTIAL_INTERVAL_MS = 1000;
/** The least new audio before a partial decode: 0.5 s. */
const PARTIAL_NEW_SAMPLES = SAMPLE_RATE / 2;

/**
 * Turns the audio of one run into text. Each closed piece is decoded once, in order. The open
 * piece is decoded again for partial text, at most once a second. One decode runs at a time, so
 * on a slow computer the partial text comes less often but does not fall behind.
 */
export class Transcriber {
  private readonly deps: TranscriberDeps;
  private readonly closed: Float32Array[] = [];
  private readonly texts: string[] = [];
  private running: Promise<void> | null = null;
  private received = 0;
  private partialStartedAt: number;
  private receivedAtPartial = 0;
  private stopped = false;
  private error: unknown = null;

  constructor(deps: TranscriberDeps) {
    this.deps = deps;
    this.partialStartedAt = deps.now();
  }

  /** Takes 16 kHz mono samples. Ignored after `stop`, or after a decode failed. */
  push(samples: Float32Array): void {
    if (this.stopped || this.error) return;
    this.received += samples.length;
    this.closed.push(...this.deps.segmenter.accept(samples));
    this.next();
  }

  /**
   * Decodes the rest and resolves with the final text: the texts of all pieces, joined by
   * spaces. Rejects with the error of a decode that failed during the run.
   */
  async stop(): Promise<string> {
    this.stopped = true;
    await this.running;
    if (this.error) throw this.error;
    this.closed.push(...this.deps.segmenter.flush());
    for (let piece = this.closed.shift(); piece; piece = this.closed.shift())
      this.texts.push(await this.deps.recognizer.decode(piece));
    return this.join([]);
  }

  private join(extra: string[]): string {
    return [...this.texts, ...extra]
      .map((text) => text.trim())
      .filter(Boolean)
      .join(' ');
  }

  private next(): void {
    if (this.running || this.stopped || this.error) return;
    const piece = this.closed.shift();
    if (piece) {
      this.run(async () => {
        this.texts.push(await this.deps.recognizer.decode(piece));
        return this.join([]);
      });
      return;
    }
    const now = this.deps.now();
    if (now - this.partialStartedAt < PARTIAL_INTERVAL_MS) return;
    if (this.received - this.receivedAtPartial < PARTIAL_NEW_SAMPLES) return;
    const open = this.deps.segmenter.open();
    if (open.length === 0) return;
    this.partialStartedAt = now;
    this.receivedAtPartial = this.received;
    this.run(async () => {
      const text = await this.deps.recognizer.decode(open);
      // A piece that closed during the decode holds the same audio, so its text comes next.
      return this.closed.length > 0 ? null : this.join([text]);
    });
  }

  private run(decode: () => Promise<string | null>): void {
    this.running = decode().then(
      (text) => {
        this.running = null;
        if (text !== null && !this.stopped) this.deps.onPartial(text);
        this.next();
      },
      (error: unknown) => {
        this.running = null;
        this.error = error;
      },
    );
  }
}
