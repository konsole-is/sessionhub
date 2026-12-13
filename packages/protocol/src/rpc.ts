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
 * several chunks, and one chunk can hold several frames.
 */
export class FrameDecoder {
  private pending = '';

  push(chunk: string): Frame[] {
    this.pending += chunk;
    const frames: Frame[] = [];
    let newline = this.pending.indexOf('\n');
    while (newline !== -1) {
      const line = this.pending.slice(0, newline).trim();
      this.pending = this.pending.slice(newline + 1);
      if (line) frames.push(JSON.parse(line) as Frame);
      newline = this.pending.indexOf('\n');
    }
    return frames;
  }
}

export function isResponse(frame: Frame): frame is ResponseFrame {
  return 'id' in frame && !('method' in frame);
}

export function isRequest(frame: Frame): frame is RequestFrame {
  return 'id' in frame && 'method' in frame;
}

/** A byte stream the client writes to and reads from, such as a socket. */
export interface Transport {
  write(data: string): void;
  onData(listener: (chunk: string) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

type Listener<N extends NotificationName> = (params: Notifications[N]) => void;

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

  constructor(transport: Transport) {
    this.transport = transport;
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

  request<M extends MethodName>(method: M, params: ParamsOf<M>): Promise<ResultOf<M>> {
    if (this.closed) return Promise.reject(new RpcError('connection closed', 'closed'));
    const id = this.nextId++;
    return new Promise<ResultOf<M>>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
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
