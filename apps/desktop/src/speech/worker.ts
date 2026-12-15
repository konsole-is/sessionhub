// The entry of the speech process, an Electron utility process. It loads sherpa-onnx, takes
// the audio of a run from the page on a port, and sends the text back on the same port.
import type { MessagePortMain } from 'electron';
import type { SpeechModelId } from '@sessionhub/protocol';
import type { SpeechEvent } from '../shared/bridge.ts';
import type { FromSpeech, ToSpeech } from '../main/speech/speech-service.ts';
import { createSegmenter, loadRecognizer } from './sherpa.ts';
import { Transcriber, type Recognizer } from './transcriber.ts';

interface Engine {
  dir: string;
  recognizer: Recognizer;
}

interface Run {
  id: number;
  port: MessagePortMain;
  transcriber: Transcriber;
  stopping: boolean;
}

const parent = process.parentPort;
let engine: Engine | null = null;
let current: Run | null = null;

const tell = (message: FromSpeech) => parent.postMessage(message);

/** Runs one decode at a time, also when a cancelled run still decodes. */
function oneAtATime(recognizer: Recognizer): Recognizer {
  let last: Promise<unknown> = Promise.resolve();
  return {
    decode(samples) {
      const next = last.then(() => recognizer.decode(samples));
      last = next.catch(() => {});
      return next;
    },
  };
}

async function load(dir: string, model: SpeechModelId): Promise<void> {
  engine = null;
  try {
    engine = { dir, recognizer: oneAtATime(await loadRecognizer(dir, model)) };
    tell({ type: 'loaded' });
  } catch (error) {
    tell({ type: 'error', message: (error as Error).message });
  }
}

function open(id: number, port: MessagePortMain): void {
  const send = (event: SpeechEvent) => {
    if (current?.port === port) port.postMessage(event);
  };
  if (!engine) {
    port.postMessage({ type: 'error', reason: 'engine', message: 'No speech model is loaded.' });
    port.close();
    tell({ type: 'ended', id });
    return;
  }
  const transcriber = new Transcriber({
    recognizer: engine.recognizer,
    segmenter: createSegmenter(engine.dir),
    now: () => performance.now(),
    onPartial: (text) => send({ type: 'partial', text }),
  });
  const run: Run = { id, port, transcriber, stopping: false };
  current = run;
  port.on('message', (event) => {
    if (current === run && !run.stopping && event.data instanceof Float32Array)
      transcriber.push(event.data);
  });
  port.start();
}

function stop(): void {
  const run = current;
  if (!run || run.stopping) return;
  run.stopping = true;
  run.transcriber.stop().then(
    (text) => end(run, { type: 'final', text }),
    (error: unknown) =>
      end(run, { type: 'error', reason: 'engine', message: (error as Error).message }),
  );
}

function end(run: Run, event: SpeechEvent): void {
  if (current !== run) return;
  run.port.postMessage(event);
  run.port.close();
  current = null;
  tell({ type: 'ended', id: run.id });
}

function cancel(): void {
  current?.port.close();
  current = null;
}

parent.on('message', (event) => {
  const message = event.data as ToSpeech;
  if (message.type === 'load') void load(message.dir, message.model);
  else if (message.type === 'run') {
    const port = event.ports[0];
    cancel();
    if (port) open(message.id, port);
  } else if (message.type === 'stop') stop();
  else cancel();
});
