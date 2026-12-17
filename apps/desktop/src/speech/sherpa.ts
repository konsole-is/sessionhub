import type { SpeechModelId } from '@sessionhub/protocol';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import sherpa from 'sherpa-onnx-node';
import { recognizerConfig } from '../main/speech/models.ts';
import type { AddPunct } from './punctuate.ts';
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

/** Loads the punctuation model whose files are in the folder dir. Null when a file is missing. */
export function loadPunctuation(dir: string): AddPunct | null {
  const model = join(dir, 'model.int8.onnx');
  const vocab = join(dir, 'bpe.vocab');
  if (!existsSync(model) || !existsSync(vocab)) return null;
  const punctuation = new sherpa.OnlinePunctuation({
    model: { cnnBilstm: model, bpeVocab: vocab, numThreads: 1, provider: 'cpu', debug: false },
  });
  return (text) => punctuation.addPunct(text);
}
