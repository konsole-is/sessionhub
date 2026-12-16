import { join } from 'node:path';
import type { SpeechModelId } from '@sessionhub/protocol';

/** One file of a speech model, pinned to a URL, a size and a SHA-256 sum. */
export interface ModelFile {
  /** The file name in the model folder. */
  name: string;
  url: string;
  /** Lower-case hex. */
  sha256: string;
  bytes: number;
}

/** The sherpa-onnx recognizer configuration of a model, as `OfflineRecognizer.createAsync` takes it. */
export interface RecognizerConfig {
  featConfig: { sampleRate: number; featureDim: number };
  modelConfig: {
    tokens: string;
    numThreads: number;
    provider: 'cpu';
    debug: boolean;
    modelType?: string;
    moonshine?: {
      preprocessor: string;
      encoder: string;
      uncachedDecoder: string;
      cachedDecoder: string;
    };
    transducer?: { encoder: string; decoder: string; joiner: string };
  };
}

// A revision in the URL keeps a file the same when its repository changes later.
function huggingFace(repo: string, revision: string, name: string, sha256: string, bytes: number) {
  const url = `https://huggingface.co/csukuangfj/${repo}/resolve/${revision}/${name}`;
  return { name, url, sha256, bytes };
}

const MOONSHINE = [
  'sherpa-onnx-moonshine-base-en-int8',
  '052b0798ad1bf046a140fdd4efcd9426530fa3f5',
] as const;
const PARAKEET = [
  'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8',
  '84b478d541cdbf0c296a7ab5f1e20a6f8f998114',
] as const;

/** The silero voice activity detector. Every model downloads it. */
export const VAD_FILE: ModelFile = {
  name: 'silero_vad.onnx',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
  sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
  bytes: 643854,
};

const files: Record<SpeechModelId, ModelFile[]> = {
  'moonshine-base': [
    huggingFace(
      ...MOONSHINE,
      'preprocess.onnx',
      'ffa630d395c5ccf76f5d4954be5b882df76aaf6491519ec01fd82ea7a3819fb2',
      14077290,
    ),
    huggingFace(
      ...MOONSHINE,
      'encode.int8.onnx',
      '7e38770f776f2e5583a53b052936005df2ba5c833d7e09c2a5fd796b94bf73e2',
      50311494,
    ),
    huggingFace(
      ...MOONSHINE,
      'uncached_decode.int8.onnx',
      'c01f4b35093bcac20d352d23a75a539e772964579f9d024a90e5e6f09cae9987',
      122120451,
    ),
    huggingFace(
      ...MOONSHINE,
      'cached_decode.int8.onnx',
      '2db74e51cedf64a8b1be3c8192e0bb5e4923af0e90bd9e87f8e8771873f8ea03',
      99983837,
    ),
    huggingFace(
      ...MOONSHINE,
      'tokens.txt',
      '1165c2aeb9f72f457a83be2d459a09054f27490acd9b41bd43794dfd25e296ea',
      436688,
    ),
    VAD_FILE,
  ],
  'parakeet-tdt-0.6b': [
    huggingFace(
      ...PARAKEET,
      'encoder.int8.onnx',
      '92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b',
      652282309,
    ),
    huggingFace(
      ...PARAKEET,
      'decoder.int8.onnx',
      '4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41',
      7257753,
    ),
    huggingFace(
      ...PARAKEET,
      'joiner.int8.onnx',
      '77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428',
      1739080,
    ),
    huggingFace(
      ...PARAKEET,
      'tokens.txt',
      'ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d',
      9384,
    ),
    VAD_FILE,
  ],
};

/** Every file that the model needs on disk, the VAD model last. */
export function modelFiles(model: SpeechModelId): ModelFile[] {
  return files[model];
}

/** The folder of a complete model. */
export function modelDir(userData: string, model: SpeechModelId): string {
  return join(userData, 'speech-models', model);
}

/** The recognizer configuration for the model whose files are in the folder dir. */
export function recognizerConfig(dir: string, model: SpeechModelId): RecognizerConfig {
  const base = {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: { tokens: join(dir, 'tokens.txt'), numThreads: 2, provider: 'cpu', debug: false },
  } as const;
  if (model === 'moonshine-base')
    return {
      ...base,
      modelConfig: {
        ...base.modelConfig,
        moonshine: {
          preprocessor: join(dir, 'preprocess.onnx'),
          encoder: join(dir, 'encode.int8.onnx'),
          uncachedDecoder: join(dir, 'uncached_decode.int8.onnx'),
          cachedDecoder: join(dir, 'cached_decode.int8.onnx'),
        },
      },
    };
  return {
    ...base,
    modelConfig: {
      ...base.modelConfig,
      modelType: 'nemo_transducer',
      transducer: {
        encoder: join(dir, 'encoder.int8.onnx'),
        decoder: join(dir, 'decoder.int8.onnx'),
        joiner: join(dir, 'joiner.int8.onnx'),
      },
    },
  };
}
