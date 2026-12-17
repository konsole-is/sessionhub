// sherpa-onnx-node ships no TypeScript types. These cover the part that the app uses.
declare module 'sherpa-onnx-node' {
  export interface Wave {
    samples: Float32Array;
    sampleRate: number;
  }

  export class OfflineStream {
    acceptWaveform(wave: Wave): void;
  }

  export class OfflineRecognizer {
    static createAsync(config: object): Promise<OfflineRecognizer>;
    createStream(): OfflineStream;
    decodeAsync(stream: OfflineStream): Promise<{ text: string }>;
  }

  export class OnlinePunctuation {
    constructor(config: object);
    addPunct(text: string): string;
  }

  export function readWave(filename: string, enableExternalBuffer?: boolean): Wave;

  const sherpa: {
    OfflineRecognizer: typeof OfflineRecognizer;
    OnlinePunctuation: typeof OnlinePunctuation;
    readWave: typeof readWave;
  };
  export default sherpa;
}
