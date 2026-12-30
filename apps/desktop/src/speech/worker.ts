// The entry of the speech process, an Electron utility process. It loads sherpa-onnx, takes
// the audio of a run from the page on a port, and sends the text back on the same port.
import type { MessagePortMain } from 'electron';
import type { SpeechModelId } from '@sessionhub/protocol';
import type { SpeechEvent } from '../shared/bridge.ts';
import type { FromSpeech, ToSpeech } from '../main/speech/speech-service.ts';
import { repunctuate, type AddPunct } from './punctuate.ts';
import { loadPunctuation, loadRecognizer } from './sherpa.ts';
import { Transcriber, type Recognizer } from './transcriber.ts';

interface Engine {
  recognizer: Recognizer;
  addPunct: AddPunct | null;
}

interface Run {
  id: number;
  port: MessagePortMain;
  transcriber: Transcriber;
  addPunct: AddPunct | null;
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

/** The punctuation model for a speech model, or null when it needs none or it cannot load. */
function tryPunctuation(dir: string, model: SpeechModelId): AddPunct | null {
  // Parakeet punctuates from the audio. The punctuation model sees only the words, and splits and
  // joins sentences that Parakeet had right.
  if (model === 'parakeet-tdt-0.6b') return null;
  try {
    return loadPunctuation(dir);
  } catch {
    return null;
  }
}

/** The text with the punctuation of the model, or the text as it is when the model fails. */
function punctuate(text: string, addPunct: AddPunct | null): string {
  if (!addPunct) return text;
  try {
    return repunctuate(text, addPunct);
  } catch {
    return text;
  }
}

async function load(dir: string, model: SpeechModelId, punctuation: string): Promise<void> {
  engine = null;
  try {
    const recognizer = oneAtATime(await loadRecognizer(dir, model));
    engine = { recognizer, addPunct: tryPunctuation(punctuation, model) };
    tell({ type: 'loaded' });
  } catch (error) {
    tell({ type: 'error', message: (error as Error).message });
  }
}

function open(id: number, port: MessagePortMain): void {
  if (!engine) {
    port.postMessage({ type: 'error', reason: 'engine', message: 'No speech model is loaded.' });
    port.close();
    tell({ type: 'ended', id });
    return;
  }
  const transcriber = new Transcriber({ recognizer: engine.recognizer });
  const run: Run = { id, port, transcriber, addPunct: engine.addPunct, stopping: false };
  current = run;
  port.on('message', (event) => {
    if (current !== run || run.stopping) return;
    if (event.data === 'stop') stop(run);
    else if (event.data instanceof Float32Array) transcriber.push(event.data);
  });
  port.start();
}

function stop(run: Run): void {
  run.stopping = true;
  run.transcriber.stop().then(
    (text) => end(run, { type: 'final', text: punctuate(text, run.addPunct) }),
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
  if (message.type === 'load') void load(message.dir, message.model, message.punctuation);
  else if (message.type === 'run') {
    const port = event.ports[0];
    cancel();
    if (port) open(message.id, port);
  } else cancel();
});
