import type { MethodName, NotificationName, Notifications, ParamsOf, ResultOf } from './methods.ts';

export interface RequestFrame {
  id: number;
  method: string;
  params: unknown;
}

export interface ResponseFrame {
  id: number;
  result?: unknown;
  error?: { message: string; code: string };
}

export interface NotificationFrame {
  method: string;
  params: unknown;
}

export type Frame = RequestFrame | ResponseFrame | NotificationFrame;

export class RpcError extends Error {
  readonly code: string;

  constructor(message: string, code = 'error') {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

export function encodeFrame(frame: Frame): string {
  return JSON.stringify(frame) + '\n';
}

/**
 * Splits a byte stream into newline-delimited JSON frames. A frame can arrive in
 * several chunks, and one chunk can hold several frames. A line that is not a JSON
 * object is skipped, and the frames after it still arrive. `push` throws a
 * FrameTooLargeError when a line, finished or not, is longer than `maxLineLength`
 * characters.
 */
export class FrameDecoder {
  private pending = '';
  private readonly maxLineLength: number;

  constructor(maxLineLength = Infinity) {
    this.maxLineLength = maxLineLength;
  }

  push(chunk: string): Frame[] {
    const frames: Frame[] = [];
    let newline = chunk.indexOf('\n');
    if (newline === -1) {
      this.pending += chunk;
      this.checkLength(this.pending);
      return frames;
    }
    let line = this.pending + chunk.slice(0, newline);
    let start = newline + 1;
    for (;;) {
      this.checkLength(line);
      const frame = parseFrame(line);
      if (frame) frames.push(frame);
      newline = chunk.indexOf('\n', start);
      if (newline === -1) break;
      line = chunk.slice(start, newline);
      start = newline + 1;
    }
    this.pending = chunk.slice(start);
    this.checkLength(this.pending);
    return frames;
  }

  private checkLength(line: string): void {
    if (line.length > this.maxLineLength) {
      this.pending = '';
      throw new FrameTooLargeError(this.maxLineLength);
    }
  }
}

/**
 * The longest request line that the daemon reads. A client reads lines of any length,
 * because a result such as a diff or a file can be large.
 */
export const MAX_REQUEST_LENGTH = 32 * 1024 * 1024;

export class FrameTooLargeError extends Error {
  constructor(maxLineLength: number) {
    super(`a frame is longer than ${maxLineLength} characters`);
    this.name = 'FrameTooLargeError';
  }
}

function parseFrame(line: string): Frame | null {
  if (!line.trim()) return null;
  try {
    const value: unknown = JSON.parse(line);
    return isObject(value) ? (value as unknown as Frame) : null;
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isResponse(frame: unknown): frame is ResponseFrame {
  return isObject(frame) && 'id' in frame && !('method' in frame);
}

export function isRequest(frame: unknown): frame is RequestFrame {
  return isObject(frame) && 'id' in frame && 'method' in frame;
}

/** A byte stream the client writes to and reads from, such as a socket. */
export interface Transport {
  /** `flushed` is called once the data left this process. */
  write(data: string, flushed?: () => void): void;
  onData(listener: (chunk: string) => void): void;
  onClose(listener: () => void): void;
  close(): void;
  /** Closes at once, and drops the data that was not sent yet. */
  destroy(): void;
}

type Listener<N extends NotificationName> = (params: Notifications[N]) => void;

export interface RequestOptions {
  /**
   * A request with no response after this many milliseconds rejects with the code
   * `timeout`, or with `unsent` when the request had not fully left this process.
   */
  timeoutMs?: number;
}

export interface RpcClientOptions extends RequestOptions {
  /** A line from the peer longer than this closes the connection. Default: no limit. */
  maxFrameLength?: number;
}

export class RpcClient {
  private nextId = 1;
  private readonly waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly listeners = new Map<string, Set<(params: unknown) => void>>();
  private readonly decoder: FrameDecoder;
  private closed = false;
  private readonly transport: Transport;

  private readonly defaultTimeoutMs: number | undefined;

  /** `options.timeoutMs` applies to each request that does not set its own. */
  constructor(transport: Transport, options: RpcClientOptions = {}) {
    this.transport = transport;
    this.decoder = new FrameDecoder(options.maxFrameLength);
    this.defaultTimeoutMs = options.timeoutMs;
    transport.onData((chunk) => {
      let frames: Frame[];
      try {
        frames = this.decoder.push(chunk);
      } catch {
        transport.destroy();
        return;
      }
      for (const frame of frames) this.handle(frame);
    });
    transport.onClose(() => {
      this.closed = true;
      for (const { reject } of this.waiting.values())
        reject(new RpcError('connection closed', 'closed'));
      this.waiting.clear();
      for (const listener of this.listeners.get('close') ?? []) listener(null);
    });
  }

  request<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
    options: RequestOptions = {},
  ): Promise<ResultOf<M>> {
    if (this.closed) return Promise.reject(new RpcError('connection closed', 'closed'));
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    let flushed = false;
    return new Promise<ResultOf<M>>((resolve, reject) => {
      const timer =
        timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              this.waiting.delete(id);
              reject(
                flushed
                  ? new RpcError(`no answer to ${method} within ${timeoutMs} ms`, 'timeout')
                  : new RpcError(`could not send ${method} within ${timeoutMs} ms`, 'unsent'),
              );
            }, timeoutMs);
      this.waiting.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as ResultOf<M>);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.transport.write(encodeFrame({ id, method, params }), () => (flushed = true));
    });
  }

  on<N extends NotificationName>(name: N, listener: Listener<N>): () => void {
    const set = this.listeners.get(name) ?? new Set();
    set.add(listener as (params: unknown) => void);
    this.listeners.set(name, set);
    return () => set.delete(listener as (params: unknown) => void);
  }

  onClose(listener: () => void): () => void {
    const set = this.listeners.get('close') ?? new Set();
    set.add(listener);
    this.listeners.set('close', set);
    return () => set.delete(listener);
  }

  /** Closes after the data that was written is sent. */
  close(): void {
    this.transport.close();
  }

  /** Closes at once, and drops the data that was not sent yet. */
  destroy(): void {
    this.transport.destroy();
  }

  private handle(frame: Frame): void {
    if (isResponse(frame)) {
      const waiter = this.waiting.get(frame.id);
      if (!waiter) return;
      this.waiting.delete(frame.id);
      if (frame.error) waiter.reject(new RpcError(frame.error.message, frame.error.code));
      else waiter.resolve(frame.result);
      return;
    }
    if (!isRequest(frame)) {
      for (const listener of this.listeners.get(frame.method) ?? []) listener(frame.params);
    }
  }
}
