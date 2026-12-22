export {};

// Runs in the audio worklet scope, whose globals the DOM types do not hold.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new () => AudioWorkletProcessor & { process(inputs: Float32Array[][]): boolean },
): void;

/** The samples of about 50 ms that each message carries. */
const MESSAGE_SAMPLES = Math.round(sampleRate / 20);

/** Posts the mono samples of its input to its port as Float32Array messages. */
class RecorderProcessor extends AudioWorkletProcessor {
  private buffer = new Float32Array(MESSAGE_SAMPLES);
  private filled = 0;
  private stopped = false;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data !== 'stop' || this.stopped) return;
      this.stopped = true;
      if (this.filled) this.port.postMessage(this.buffer.slice(0, this.filled));
      this.port.postMessage(null);
    };
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.stopped) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    let read = 0;
    while (read < channel.length) {
      const count = Math.min(channel.length - read, this.buffer.length - this.filled);
      this.buffer.set(channel.subarray(read, read + count), this.filled);
      this.filled += count;
      read += count;
      if (this.filled === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(MESSAGE_SAMPLES);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('sessionhub-recorder', RecorderProcessor);
