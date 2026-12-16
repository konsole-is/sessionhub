// Times the decode of recorded speech with a speech to text model, on the CPU. Run it by
// hand: it downloads the model on first use, and it is not part of the test suite.
//
// Usage: node scripts/speech-benchmark.ts --model <id> [--user-data <folder>] <wav>...
//
// Each WAV file must be 16 kHz mono. The models go to <folder>/speech-models, as in the app.
// The default folder is ~/.cache/sessionhub-speech-benchmark.
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import type sherpaOnnx from 'sherpa-onnx-node';
import { speechModelIds, type SpeechModelId } from '../packages/protocol/src/config.ts';
import { ensureModel } from '../apps/desktop/src/main/speech/download.ts';
import { loadRecognizer } from '../apps/desktop/src/speech/sherpa.ts';

// sherpa-onnx-node is a dependency of the desktop app, not of the workspace root.
const sherpa = createRequire(new URL('../apps/desktop/package.json', import.meta.url))(
  'sherpa-onnx-node',
) as typeof sherpaOnnx;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string', default: 'moonshine-base' },
    'user-data': {
      type: 'string',
      default: join(homedir(), '.cache', 'sessionhub-speech-benchmark'),
    },
  },
});
const model = values.model as SpeechModelId;
if (!speechModelIds.includes(model) || positionals.length === 0) {
  process.stderr.write(
    `Usage: node scripts/speech-benchmark.ts --model <${speechModelIds.join('|')}> <wav>...\n`,
  );
  process.exit(2);
}

let shown = -1;
const dir = await ensureModel({
  userData: values['user-data'],
  model,
  onProgress(received, total) {
    const percent = Math.floor((received / total) * 100);
    if (percent === shown) return;
    shown = percent;
    process.stderr.write(`\rDownloading ${model}: ${percent}%`);
  },
});
if (shown >= 0) process.stderr.write('\n');

let started = performance.now();
const recognizer = await loadRecognizer(dir, model);
console.log(`model ${model}, loaded in ${Math.round(performance.now() - started)} ms`);

for (const file of positionals) {
  const wave = sherpa.readWave(file);
  if (wave.sampleRate !== 16000) throw new Error(`${file} is not 16 kHz.`);
  const seconds = (wave.samples.length / wave.sampleRate).toFixed(1);
  started = performance.now();
  const text = await recognizer.decode(wave.samples);
  const ms = Math.round(performance.now() - started);
  console.log(`${basename(file)}\t${seconds} s\t${ms} ms\t${text.trim()}`);
}
