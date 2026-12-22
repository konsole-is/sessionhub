import type { SpeechModelId } from '@sessionhub/protocol';
import { channels, type SpeechEvent } from '../../shared/bridge.ts';
import type { ensureModel } from './download.ts';

/** A message from the main process to the speech process. */
export type ToSpeech =
  /** `punctuation` is the folder of the punctuation model. Its files can be missing. */
  | { type: 'load'; dir: string; model: SpeechModelId; punctuation: string }
  /** Comes with the port of the run, which carries the audio in and the text out. */
  | { type: 'run'; id: number }
  | { type: 'cancel' };

/** A message from the speech process to the main process. */
export type FromSpeech =
  | { type: 'loaded' }
  | { type: 'error'; message: string }
  /** The run sent its last message on its port. A cancelled run does not end with this. */
  | { type: 'ended'; id: number };

/** The part of an Electron `UtilityProcess` that the service uses. */
export interface SpeechChild {
  postMessage(message: ToSpeech, transfer?: unknown[]): void;
  on(event: 'message', listener: (message: FromSpeech) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
}

/** The part of an Electron `WebContents` that the service uses. */
export interface SpeechSender {
  readonly id: number;
  send(channel: string, ...args: unknown[]): void;
  postMessage(channel: string, message: unknown, transfer?: unknown[]): void;
  isDestroyed(): boolean;
}

export interface SpeechServiceDeps {
  userData: string;
  /** The folder of the punctuation model that ships with the app. */
  punctuation: string;
  fork: () => SpeechChild;
  ensureModel: typeof ensureModel;
  /** A new pair of connected ports: one for the speech process and one for the page. */
  channel: () => { worker: { close(): void }; page: unknown };
}

interface Run {
  id: number;
  request: number;
  sender: SpeechSender;
  pending: { close(): void } | null;
  /** Rejects the start that waits. Null once the run is open. */
  reject: ((error: Error) => void) | null;
}

interface Load {
  model: SpeechModelId;
  timer: NodeJS.Timeout;
  done: Promise<void>;
  settle: (error: Error | null) => void;
}

const STOPPED = 'The speech process stopped.';
const IDLE_MS = 5 * 60_000;
// At 16 kHz a stalled load can queue about 3.8 MB of mono samples in one minute.
const LOAD_MS = 60_000;

/**
 * Owns the speech process and the one run of the app. A run belongs to the window that started
 * it. The speech process keeps a loaded model for five idle minutes. After it exits the next
 * start forks a fresh process.
 */
export class SpeechService {
  private readonly deps: SpeechServiceDeps;
  private child: SpeechChild | null = null;
  private loaded: SpeechModelId | null = null;
  private loading: Load | null = null;
  private run: Run | null = null;
  private runs = 0;
  private idleTimer?: NodeJS.Timeout;

  constructor(deps: SpeechServiceDeps) {
    this.deps = deps;
  }

  /**
   * Sends the page its port once the model is on disk. Audio and the stop message can queue
   * there until the engine is ready. Resolves when the worker takes its port. Rejects on
   * cancellation, a busy window, or a download or engine error. A cancelled download continues
   * for the next run. The request number identifies the page's attempt on all replies.
   */
  start(sender: SpeechSender, model: SpeechModelId, request: number): Promise<void> {
    if (this.run && this.run.sender.id !== sender.id)
      return Promise.reject(new Error('Speech to text is busy in another window.'));
    if (this.run) this.cancel();
    return new Promise<void>((resolve, reject) => {
      const run: Run = { id: ++this.runs, request, sender, pending: null, reject };
      this.run = run;
      const current = () => this.run === run;
      const fail = (reason: SpeechEvent & { type: 'error' }) => {
        if (!current()) return;
        this.finishRun();
        send(run, reason);
        reject(new Error(reason.message));
      };
      this.deps
        .ensureModel({
          userData: this.deps.userData,
          model,
          onProgress: (received, total) => {
            if (current()) send(run, { type: 'downloading', model, received, total });
          },
        })
        .then(
          async (dir) => {
            if (!current()) return;
            clearTimeout(this.idleTimer);
            this.idleTimer = undefined;
            try {
              const ports = this.deps.channel();
              run.pending = ports.worker;
              sender.postMessage(channels.speechPort, request, [ports.page]);
              await this.load(run, dir, model);
              if (!current()) return;
              if (!this.child) throw new Error(STOPPED);
              this.child.postMessage({ type: 'run', id: run.id }, [ports.worker]);
              run.pending = null;
              run.reject = null;
              resolve();
            } catch (error) {
              fail({ type: 'error', reason: 'engine', message: (error as Error).message });
            }
          },
          (error: unknown) =>
            fail({ type: 'error', reason: 'download', message: (error as Error).message }),
        );
    });
  }

  /** Drops the open run, or rejects the start that waits, with no `final` event. */
  cancel(): void {
    const run = this.run;
    if (!run) return;
    this.finishRun();
    if (run.reject) run.reject(new Error('Speech to text was cancelled.'));
    else this.child?.postMessage({ type: 'cancel' });
  }

  /** Cancels only the run owned by the given window. */
  forgetSender(id: number): void {
    if (this.run?.sender.id === id) this.cancel();
  }

  /** Stops the speech process. */
  dispose(): void {
    this.cancel();
    this.retire();
  }

  private finishRun(): void {
    this.run?.pending?.close();
    this.run = null;
    if (this.child && !this.idleTimer) this.idleTimer = setTimeout(() => this.retire(), IDLE_MS);
  }

  private retire(): void {
    const child = this.child;
    if (!child) return;
    // A new run can start before kill() delivers the exit event.
    this.exited(child);
    child.kill();
  }

  private async load(run: Run, dir: string, model: SpeechModelId): Promise<void> {
    const child = this.spawn();
    if (this.loading?.model === model) return this.loading.done;
    if (this.loading) {
      // The speech process answers a load with no id, so one load runs at a time.
      await this.loading.done.catch(() => {});
      if (this.run === run) return this.load(run, dir, model);
      return;
    }
    if (this.loaded === model) return;
    const { promise: done, resolve, reject } = Promise.withResolvers<void>();
    const settle = (error: Error | null) => (error ? reject(error) : resolve());
    const timer = setTimeout(() => this.retire(), LOAD_MS);
    this.loading = { model, done, settle, timer };
    this.loaded = null;
    try {
      child.postMessage({ type: 'load', dir, model, punctuation: this.deps.punctuation });
    } catch {
      this.retire();
    }
    return done;
  }

  private spawn(): SpeechChild {
    if (this.child) return this.child;
    const child = this.deps.fork();
    this.child = child;
    child.on('message', (message) => this.receive(child, message));
    child.on('exit', () => this.exited(child));
    return child;
  }

  private receive(child: SpeechChild, message: FromSpeech): void {
    if (child !== this.child) return;
    if (message.type === 'ended') {
      if (this.run?.id === message.id) this.finishRun();
      return;
    }
    const load = this.loading;
    if (!load) return;
    clearTimeout(load.timer);
    this.loading = null;
    if (message.type === 'loaded') {
      this.loaded = load.model;
      load.settle(null);
    } else load.settle(new Error(message.message));
  }

  private exited(child: SpeechChild): void {
    if (child !== this.child) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.child = null;
    this.loaded = null;
    const load = this.loading;
    this.loading = null;
    clearTimeout(load?.timer);
    load?.settle(new Error(STOPPED));
    const run = this.run;
    if (run && !run.reject) {
      this.run = null;
      send(run, { type: 'error', reason: 'engine', message: STOPPED });
    }
  }
}

function send({ sender, request }: Run, event: SpeechEvent): void {
  if (!sender.isDestroyed()) sender.send(channels.speechEvent, event, request);
}
