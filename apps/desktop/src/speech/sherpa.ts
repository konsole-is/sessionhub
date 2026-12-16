import type { SpeechModelId } from '@sessionhub/protocol';
import sherpa from 'sherpa-onnx-node';
import { recognizerConfig } from '../main/speech/models.ts';
import type { Recognizer } from './transcriber.ts';

const SAMPLE_RATE = 16000;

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
