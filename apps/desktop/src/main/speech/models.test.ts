// @vitest-environment node
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { speechModelIds } from '@sessionhub/protocol';
import { modelDir, modelFiles, recognizerConfig, VAD_FILE } from './models.ts';

const VAD_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx';

describe('modelFiles', () => {
  it.each(speechModelIds)('pins every file of %s to a known host', (model) => {
    for (const file of modelFiles(model)) {
      expect(
        file.url.startsWith('https://huggingface.co/csukuangfj/') || file.url === VAD_URL,
      ).toBe(true);
    }
  });

  it.each(speechModelIds)('gives every file of %s a SHA-256 sum and a size', (model) => {
    for (const file of modelFiles(model)) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.bytes).toBeGreaterThan(0);
    }
  });

  it.each(speechModelIds)('ends the files of %s with the VAD model', (model) => {
    expect(modelFiles(model).at(-1)).toBe(VAD_FILE);
  });

  it.each(speechModelIds)('gives the files of %s distinct names', (model) => {
    const names = modelFiles(model).map((file) => file.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('modelDir', () => {
  it('puts a model in its own folder under speech-models', () => {
    expect(modelDir('/data', 'moonshine-base')).toBe(
      join('/data', 'speech-models', 'moonshine-base'),
    );
  });
});

describe('recognizerConfig', () => {
  it('points Moonshine at its four model files and its tokens', () => {
    const config = recognizerConfig('/m', 'moonshine-base');
    expect(config.modelConfig.moonshine).toEqual({
      preprocessor: join('/m', 'preprocess.onnx'),
      encoder: join('/m', 'encode.int8.onnx'),
      uncachedDecoder: join('/m', 'uncached_decode.int8.onnx'),
      cachedDecoder: join('/m', 'cached_decode.int8.onnx'),
    });
    expect(config.modelConfig.tokens).toBe(join('/m', 'tokens.txt'));
  });

  it('loads Parakeet as a NeMo transducer', () => {
    const config = recognizerConfig('/m', 'parakeet-tdt-0.6b');
    expect(config.modelConfig.modelType).toBe('nemo_transducer');
    expect(config.modelConfig.transducer).toEqual({
      encoder: join('/m', 'encoder.int8.onnx'),
      decoder: join('/m', 'decoder.int8.onnx'),
      joiner: join('/m', 'joiner.int8.onnx'),
    });
    expect(config.modelConfig.tokens).toBe(join('/m', 'tokens.txt'));
  });

  it.each(speechModelIds)('decodes %s at 16 kHz with two threads', (model) => {
    const config = recognizerConfig('/m', model);
    expect(config.featConfig).toEqual({ sampleRate: 16000, featureDim: 80 });
    expect(config.modelConfig.numThreads).toBe(2);
  });

  it.each(speechModelIds)('names only files that %s downloads', (model) => {
    const names = new Set(modelFiles(model).map((file) => join('/m', file.name)));
    const { modelConfig } = recognizerConfig('/m', model);
    const paths = [
      modelConfig.tokens,
      ...Object.values(modelConfig.moonshine ?? {}),
      ...Object.values(modelConfig.transducer ?? {}),
    ];
    for (const path of paths) expect(names.has(path)).toBe(true);
  });
});
