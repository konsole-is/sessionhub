import { describe, expect, it, vi } from 'vitest';
import {
  encodeFrame,
  FrameDecoder,
  isRequest,
  isResponse,
  RpcClient,
  type Transport,
} from './rpc.ts';

function fakeTransport() {
  const written: string[] = [];
  let onData: (chunk: string) => void = () => {};
  let onClose: () => void = () => {};
  const transport: Transport = {
    write: (data) => written.push(data),
    onData: (listener) => (onData = listener),
    onClose: (listener) => (onClose = listener),
    close: () => onClose(),
  };
  return { transport, written, receive: (chunk: string) => onData(chunk), close: () => onClose() };
}

describe('FrameDecoder', () => {
  it('joins a frame that arrives in pieces and splits chunks that hold several frames', () => {
    const decoder = new FrameDecoder();
    const a = encodeFrame({ id: 1, result: 'a' });
    const b = encodeFrame({ method: 'changed', params: { topic: 'sessions', sessionId: null } });

    expect(decoder.push(a.slice(0, 5))).toEqual([]);
    expect(decoder.push(a.slice(5) + b)).toEqual([
      { id: 1, result: 'a' },
      { method: 'changed', params: { topic: 'sessions', sessionId: null } },
    ]);
  });

  it('skips a line that is not a JSON object and keeps the frames after it', () => {
    const decoder = new FrameDecoder();
    const chunk = [
      '{oops',
      'null',
      '42',
      '[1]',
      '"text"',
      encodeFrame({ id: 2, result: 'b' }),
    ].join('\n');

    expect(decoder.push(chunk)).toEqual([{ id: 2, result: 'b' }]);
    expect(decoder.push(encodeFrame({ id: 3, result: 'c' }))).toEqual([{ id: 3, result: 'c' }]);
  });

  it('joins a frame that arrives one character at a time', () => {
    const decoder = new FrameDecoder();
    const frame = encodeFrame({ id: 1, result: 'x'.repeat(50) });
    const frames = [...frame].flatMap((char) => decoder.push(char));

    expect(frames).toEqual([{ id: 1, result: 'x'.repeat(50) }]);
  });
});

describe('isRequest and isResponse', () => {
  it('reject a value that is not an object', () => {
    for (const value of [null, 42, 'id', [1]]) {
      expect(isRequest(value)).toBe(false);
      expect(isResponse(value)).toBe(false);
    }
  });
});

describe('RpcClient', () => {
  it('resolves a request with the result of the response that has its id', async () => {
    const { transport, written, receive } = fakeTransport();
    const client = new RpcClient(transport);

    const pending = client.request('sessions.list', {});
    const sent = JSON.parse(written[0]!) as { id: number; method: string };
    expect(sent.method).toBe('sessions.list');
    receive(encodeFrame({ id: sent.id, result: [] }));

    await expect(pending).resolves.toEqual([]);
  });

  it('rejects a request with the error of its response', async () => {
    const { transport, written, receive } = fakeTransport();
    const client = new RpcClient(transport);

    const pending = client.request('sessions.archive', { sessionId: 'x' });
    const { id } = JSON.parse(written[0]!) as { id: number };
    receive(encodeFrame({ id, error: { message: 'no session x', code: 'not_found' } }));

    await expect(pending).rejects.toMatchObject({ message: 'no session x', code: 'not_found' });
  });

  it('rejects pending requests when the connection closes', async () => {
    const { transport, close } = fakeTransport();
    const client = new RpcClient(transport);

    const pending = client.request('sessions.list', {});
    close();

    await expect(pending).rejects.toMatchObject({ code: 'closed' });
  });

  it('keeps working after a line that is not JSON', async () => {
    const { transport, written, receive } = fakeTransport();
    const client = new RpcClient(transport);

    const pending = client.request('sessions.list', {});
    const { id } = JSON.parse(written[0]!) as { id: number };
    receive('not json\n' + encodeFrame({ id, result: [] }));

    await expect(pending).resolves.toEqual([]);
  });

  it('rejects a request with the code timeout when no response comes in time', async () => {
    vi.useFakeTimers();
    try {
      const { transport, written, receive } = fakeTransport();
      const client = new RpcClient(transport, { timeoutMs: 1000 });

      const pending = client.request('sessions.list', {});
      const settled = expect(pending).rejects.toMatchObject({ code: 'timeout' });
      await vi.advanceTimersByTimeAsync(1000);
      await settled;

      const { id } = JSON.parse(written[0]!) as { id: number };
      receive(encodeFrame({ id, result: [] }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets one request set a longer timeout than the client default', async () => {
    vi.useFakeTimers();
    try {
      const { transport, written, receive } = fakeTransport();
      const client = new RpcClient(transport, { timeoutMs: 1000 });

      const pending = client.request('sessions.list', {}, { timeoutMs: 5000 });
      await vi.advanceTimersByTimeAsync(2000);
      const { id } = JSON.parse(written[0]!) as { id: number };
      receive(encodeFrame({ id, result: [] }));

      await expect(pending).resolves.toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('delivers notifications to the listeners of their name', () => {
    const { transport, receive } = fakeTransport();
    const client = new RpcClient(transport);
    const heard: unknown[] = [];
    client.on('terminal.data', (params) => heard.push(params));

    receive(encodeFrame({ method: 'terminal.data', params: { terminalId: 't1', data: 'hi' } }));

    expect(heard).toEqual([{ terminalId: 't1', data: 'hi' }]);
  });
});
