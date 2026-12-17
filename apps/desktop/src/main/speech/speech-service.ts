import type { SpeechModelId } from '@sessionhub/protocol';
import { channels, type SpeechEvent } from '../../shared/bridge.ts';
import type { ensureModel } from './download.ts';

/** A message from the main process to the speech process. */
export type ToSpeech =
  /** `punctuation` is the folder of the punctuation model. Its files can be missing. */
  | { type: 'load'; dir: string; model: SpeechModelId; punctuation: string }
  /** Comes with the port of the run, which carries the audio in and the text out. */
  | { type: 'run'; id: number }
  | { type: 'stop' }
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
  channel: () => { worker: unknown; page: unknown };
}

interface Run {
  id: number;
  sender: SpeechSender;
  open: boolean;
  /** Rejects the start that waits. Null once the run is open. */
  reject: ((error: Error) => void) | null;
}

interface Load {
  model: SpeechModelId;
  done: Promise<void>;
  settle: (error: Error | null) => void;
}

const STOPPED = 'The speech process stopped.';

/**
 * Owns the speech process and the one run of the app. A run belongs to the window that started
 * it. The speech process keeps a loaded model between runs. When it stops, the next start forks a
 * fresh one.
 */
export class SpeechService {
  private readonly deps: SpeechServiceDeps;
  private child: SpeechChild | null = null;
  private loaded: SpeechModelId | null = null;
  private loading: Load | null = null;
  private run: Run | null = null;
  private runs = 0;

  constructor(deps: SpeechServiceDeps) {
    this.deps = deps;
  }

  /**
   * Opens a run for the window sender. Downloads and loads the model first when needed, and
   * sends the window `downloading` events meanwhile. Resolves when the window has the port of
   * the run. Rejects when another window has a run, when `cancel` or `stop` came first, or with
   * the message of the error event that it sent the window. A cancelled start does not stop
   * the download, so a later start can use it.
   */
  start(sender: SpeechSender, model: SpeechModelId): Promise<void> {
    if (this.run && this.run.sender.id !== sender.id)
      return Promise.reject(new Error('Speech to text is busy in another window.'));
    if (this.run) this.cancel();
    return new Promise<void>((resolve, reject) => {
      const run: Run = { id: ++this.runs, sender, open: false, reject };
      this.run = run;
      const current = () => this.run === run;
      const fail = (reason: SpeechEvent & { type: 'error' }) => {
        if (!current()) return;
        this.run = null;
        send(sender, reason);
        reject(new Error(reason.message));
      };
      this.deps
        .ensureModel({
          userData: this.deps.userData,
          model,
          onProgress: (received, total) => {
            if (current()) send(sender, { type: 'downloading', model, received, total });
          },
        })
        .then(
          async (dir) => {
            if (!current()) return;
            try {
              await this.load(dir, model);
            } catch (error) {
              fail({ type: 'error', reason: 'engine', message: (error as Error).message });
              return;
            }
            if (!current() || !this.child) return;
            const ports = this.deps.channel();
            this.child.postMessage({ type: 'run', id: run.id }, [ports.worker]);
            sender.postMessage(channels.speechPort, null, [ports.page]);
            run.open = true;
            run.reject = null;
            resolve();
          },
          (error: unknown) =>
            fail({ type: 'error', reason: 'download', message: (error as Error).message }),
        );
    });
  }

  /**
   * Asks for the final text of the open run, which the speech process sends on the port. The
   * run stays busy until that text is sent. A start that waits is cancelled.
   */
  stop(): void {
    if (!this.run) return;
    if (!this.run.open) this.cancel();
    else this.child?.postMessage({ type: 'stop' });
  }

  /** Drops the open run, or rejects the start that waits, with no `final` event. */
  cancel(): void {
    const run = this.run;
    if (!run) return;
    this.run = null;
    if (run.open) this.child?.postMessage({ type: 'cancel' });
    run.reject?.(new Error('Speech to text was cancelled.'));
  }

  /** Drops the run of a window that closed. */
  forgetSender(id: number): void {
    if (this.run?.sender.id === id) this.cancel();
  }

  /** Stops the speech process. */
  dispose(): void {
    this.cancel();
    this.child?.kill();
  }

  private async load(dir: string, model: SpeechModelId): Promise<void> {
    const child = this.spawn();
    if (this.loading?.model === model) return this.loading.done;
    if (this.loading) {
      // The speech process answers a load with no id, so one load runs at a time.
      await this.loading.done.catch(() => {});
      return this.load(dir, model);
    }
    if (this.loaded === model) return;
    let settle!: (error: Error | null) => void;
    const done = new Promise<void>((resolve, reject) => {
      settle = (error) => (error ? reject(error) : resolve());
    });
    this.loading = { model, done, settle };
    this.loaded = null;
    child.postMessage({ type: 'load', dir, model, punctuation: this.deps.punctuation });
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
      if (this.run?.id === message.id) this.run = null;
      return;
    }
    const load = this.loading;
    if (!load) return;
    this.loading = null;
    if (message.type === 'loaded') {
      this.loaded = load.model;
      load.settle(null);
    } else load.settle(new Error(message.message));
  }

  private exited(child: SpeechChild): void {
    if (child !== this.child) return;
    this.child = null;
    this.loaded = null;
    const load = this.loading;
    this.loading = null;
    load?.settle(new Error(STOPPED));
    const run = this.run;
    if (run?.open) {
      this.run = null;
      send(run.sender, { type: 'error', reason: 'engine', message: STOPPED });
    }
  }
}

function send(sender: SpeechSender, event: SpeechEvent): void {
  if (!sender.isDestroyed()) sender.send(channels.speechEvent, event);
}
