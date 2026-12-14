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
 * object is skipped, and the frames after it still arrive.
 */
export class FrameDecoder {
  private pending = '';

  push(chunk: string): Frame[] {
    const frames: Frame[] = [];
    let newline = chunk.indexOf('\n');
    if (newline === -1) {
      this.pending += chunk;
      return frames;
    }
    let line = this.pending + chunk.slice(0, newline);
    let start = newline + 1;
    for (;;) {
      const frame = parseFrame(line);
      if (frame) frames.push(frame);
      newline = chunk.indexOf('\n', start);
      if (newline === -1) break;
      line = chunk.slice(start, newline);
      start = newline + 1;
    }
    this.pending = chunk.slice(start);
    return frames;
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
  write(data: string): void;
  onData(listener: (chunk: string) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

type Listener<N extends NotificationName> = (params: Notifications[N]) => void;

export interface RequestOptions {
  /** A request with no response after this many milliseconds rejects with the code `timeout`. */
  timeoutMs?: number;
}

export class RpcClient {
  private nextId = 1;
  private readonly waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly listeners = new Map<string, Set<(params: unknown) => void>>();
  private readonly decoder = new FrameDecoder();
  private closed = false;
  private readonly transport: Transport;

  private readonly defaultTimeoutMs: number | undefined;

  /** `options.timeoutMs` applies to each request that does not set its own. */
  constructor(transport: Transport, options: RequestOptions = {}) {
    this.transport = transport;
    this.defaultTimeoutMs = options.timeoutMs;
    transport.onData((chunk) => {
      for (const frame of this.decoder.push(chunk)) this.handle(frame);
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
    return new Promise<ResultOf<M>>((resolve, reject) => {
      const timer =
        timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              this.waiting.delete(id);
              reject(new RpcError(`no answer to ${method} within ${timeoutMs} ms`, 'timeout'));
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
      this.transport.write(encodeFrame({ id, method, params }));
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

  close(): void {
    this.transport.close();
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
