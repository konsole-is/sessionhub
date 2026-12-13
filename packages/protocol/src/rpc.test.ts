import { describe, expect, it } from 'vitest';
import { encodeFrame, FrameDecoder, RpcClient, type Transport } from './rpc.ts';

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

  it('delivers notifications to the listeners of their name', () => {
    const { transport, receive } = fakeTransport();
    const client = new RpcClient(transport);
    const heard: unknown[] = [];
    client.on('terminal.data', (params) => heard.push(params));

    receive(encodeFrame({ method: 'terminal.data', params: { terminalId: 't1', data: 'hi' } }));

    expect(heard).toEqual([{ terminalId: 't1', data: 'hi' }]);
  });
});
