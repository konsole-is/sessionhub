import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig, type Session, type Terminal } from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { NOT_SENT_MESSAGE, NO_AGENT_MESSAGE } from './errors.ts';
import { openRecorder } from './recorder.ts';
import { useSpeechController } from './useSpeech.tsx';

vi.mock('./recorder.ts', () => ({ openRecorder: vi.fn() }));

const terminal = (patch: Partial<Terminal> = {}): Terminal => ({
  id: 't1',
  sessionId: 's1',
  kind: 'agent',
  title: 'claude',
  cwd: '/work/widgets-api',
  alive: true,
  ...patch,
});

// The recorder that the controller opened last, with the callbacks that it gave.
let recorder: {
  close: ReturnType<typeof vi.fn<() => void>>;
  onSamples: (samples: Float32Array) => void;
  onLevel: (level: number) => void;
} | null = null;

beforeEach(() => {
  recorder = null;
  vi.mocked(openRecorder).mockImplementation(async (onSamples, onLevel) => {
    recorder = { close: vi.fn<() => void>(), onSamples, onLevel };
    return recorder;
  });
});
afterEach(() => vi.useRealTimers());

const setup = (
  options: {
    sessions?: Session[];
    terminals?: Record<string, Terminal[]>;
  } = {},
) => {
  const sessions = options.sessions ?? [session({ id: 's1' }), session({ id: 's2' })];
  const terminals = options.terminals ?? {
    s1: [terminal({ id: 't1', sessionId: 's1' })],
    s2: [terminal({ id: 't2', sessionId: 's2' })],
  };
  const bridge = installBridge({
    'config.get': () => ({ ...defaultConfig(), speech: { model: 'parakeet-tdt-0.6b' } }),
    'terminals.list': ({ sessionId }) => terminals[sessionId] ?? [],
    'terminals.write': () => null,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(keys.sessions, sessions);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useSpeechController(), { wrapper });
  const writes = () =>
    bridge.request.mock.calls.filter(([method]) => method === 'terminals.write').map(([, p]) => p);
  return { ...bridge, client, hook, writes, sessions };
};

type Setup = ReturnType<typeof setup>;

const hold = (s: Setup, sessionId = 's1') =>
  act(() => void s.hook.result.current.talk({ kind: 'keydown', repeat: false }, sessionId));
const release = (s: Setup) => act(() => void s.hook.result.current.talk({ kind: 'keyup' }, null));

/** Holds the key until the recorder is open. */
const listen = async (s: Setup, sessionId = 's1') => {
  hold(s, sessionId);
  await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
  await act(async () => s.speech.ready());
  await waitFor(() => expect(s.hook.result.current.view.phase).toBe('listening'));
};

describe('useSpeechController', () => {
  it('types the cleaned final text into the agent terminal of the session, once', async () => {
    const s = setup();
    await listen(s);
    expect(s.speech.speech.start).toHaveBeenCalledWith('parakeet-tdt-0.6b');
    act(() => s.speech.emit({ type: 'partial', text: 'hel' }));
    expect(s.hook.result.current.view).toMatchObject({ phase: 'listening', text: 'hel' });
    release(s);
    expect(recorder!.close).toHaveBeenCalled();
    expect(s.speech.speech.stop).toHaveBeenCalled();
    expect(s.hook.result.current.view).toMatchObject({ phase: 'transcribing', text: 'hel' });
    act(() => s.speech.emit({ type: 'final', text: 'hello\n' }));
    await waitFor(() => expect(s.hook.result.current.view.phase).toBe('idle'));
    expect(s.writes()).toEqual([{ terminalId: 't1', data: 'hello ' }]);
  });

  it('sends the audio of the recorder to the engine and shows its level', async () => {
    const s = setup();
    await listen(s);
    const samples = new Float32Array(4);
    act(() => {
      recorder!.onSamples(samples);
      recorder!.onLevel(0.5);
    });
    expect(s.speech.speech.pushAudio).toHaveBeenCalledWith(samples);
    expect(s.hook.result.current.view).toMatchObject({ phase: 'listening', level: 0.5 });
  });

  it('types into the session where listening started after the owner moved to another', async () => {
    const s = setup();
    act(() => void s.hook.result.current.talk({ kind: 'click' }, 's1'));
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    await act(async () => s.speech.ready());
    await waitFor(() => expect(s.hook.result.current.view.phase).toBe('listening'));
    expect(s.hook.result.current.sessionId).toBe('s1');
    // The owner shows s2 and clicks its button, which stops the run.
    act(() => void s.hook.result.current.talk({ kind: 'click' }, 's2'));
    expect(s.speech.speech.stop).toHaveBeenCalled();
    act(() => s.speech.emit({ type: 'final', text: 'hello' }));
    await waitFor(() => expect(s.hook.result.current.view.phase).toBe('idle'));
    expect(s.writes()).toEqual([{ terminalId: 't1', data: 'hello ' }]);
  });

  it('cancels and records nothing when the key is released during the download', async () => {
    const s = setup();
    hold(s);
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    act(() =>
      s.speech.emit({ type: 'downloading', model: 'parakeet-tdt-0.6b', received: 10, total: 40 }),
    );
    expect(s.hook.result.current.view).toEqual({ phase: 'downloading', received: 10, total: 40 });
    release(s);
    expect(s.speech.speech.cancel).toHaveBeenCalled();
    expect(s.hook.result.current.view).toEqual({ phase: 'idle' });
    act(() => s.speech.emit({ type: 'final', text: 'late' }));
    await act(async () => {});
    expect(openRecorder).not.toHaveBeenCalled();
    expect(s.writes()).toEqual([]);
  });

  it('cancels when start resolves after the key was released', async () => {
    const s = setup();
    hold(s);
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    // A start that the engine resolved just before it saw the cancel.
    s.speech.speech.cancel.mockImplementationOnce(async () => {});
    release(s);
    await act(async () => s.speech.ready());
    expect(s.speech.speech.cancel).toHaveBeenCalledTimes(2);
    expect(openRecorder).not.toHaveBeenCalled();
  });

  it('closes the recorder and shows the error when the engine fails during listening', async () => {
    const s = setup();
    await listen(s);
    act(() =>
      s.speech.emit({ type: 'error', reason: 'engine', message: 'The speech process stopped.' }),
    );
    expect(recorder!.close).toHaveBeenCalled();
    expect(s.hook.result.current.view).toEqual({
      phase: 'error',
      message: 'Speech to text stopped. Try again.',
    });
    expect(s.hook.result.current.sessionId).toBe('s1');
  });

  it('starts again after an error', async () => {
    const s = setup();
    await listen(s);
    act(() => s.speech.emit({ type: 'error', reason: 'engine', message: 'stopped' }));
    release(s);
    s.speech.speech.start.mockClear();
    await listen(s);
    expect(s.speech.speech.start).toHaveBeenCalledTimes(1);
  });

  it('shows the message for no microphone and cancels the run', async () => {
    const s = setup();
    vi.mocked(openRecorder).mockRejectedValueOnce(new DOMException('none', 'NotFoundError'));
    hold(s);
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    await act(async () => s.speech.ready());
    await waitFor(() =>
      expect(s.hook.result.current.view).toEqual({
        phase: 'error',
        message: 'No microphone found. Connect a microphone and try again.',
      }),
    );
    expect(s.speech.speech.cancel).toHaveBeenCalled();
  });

  it('shows the message for a refused microphone from getUserMedia', async () => {
    const s = setup();
    vi.mocked(openRecorder).mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    hold(s);
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    await act(async () => s.speech.ready());
    await waitFor(() =>
      expect(s.hook.result.current.view).toMatchObject({
        phase: 'error',
        message: expect.stringContaining('refused access to the microphone'),
      }),
    );
  });

  it('does not start the engine when the system refuses the microphone', async () => {
    const s = setup();
    s.speech.speech.requestMicrophone.mockResolvedValueOnce(false);
    hold(s);
    await waitFor(() => expect(s.hook.result.current.view.phase).toBe('error'));
    expect(s.hook.result.current.view).toMatchObject({
      message: expect.stringContaining('refused access to the microphone'),
    });
    expect(s.speech.speech.start).not.toHaveBeenCalled();
  });

  it('shows the reason when start fails without an error event', async () => {
    const s = setup();
    hold(s);
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    await act(async () => s.speech.fail(new Error('Speech to text is busy in another window.')));
    expect(s.hook.result.current.view).toEqual({
      phase: 'error',
      message: 'Speech to text is busy in another window.',
    });
  });

  it('writes nothing to an ended session and says that the text was not sent', async () => {
    const s = setup();
    await listen(s);
    release(s);
    act(() => s.client.setQueryData(keys.sessions, [session({ id: 's1', state: 'ended' })]));
    act(() => s.speech.emit({ type: 'final', text: 'hello' }));
    await waitFor(() =>
      expect(s.hook.result.current.view).toEqual({ phase: 'error', message: NOT_SENT_MESSAGE }),
    );
    expect(s.writes()).toEqual([]);
  });

  it('writes nothing when the agent terminal stopped during the run', async () => {
    const terminals = { s1: [terminal()] };
    const s = setup({ terminals });
    await listen(s);
    release(s);
    terminals.s1 = [terminal({ alive: false })];
    act(() => s.speech.emit({ type: 'final', text: 'hello' }));
    await waitFor(() =>
      expect(s.hook.result.current.view).toEqual({ phase: 'error', message: NOT_SENT_MESSAGE }),
    );
    expect(s.writes()).toEqual([]);
  });

  it('writes nothing for a final text that is empty after cleaning', async () => {
    const s = setup();
    await listen(s);
    release(s);
    act(() => s.speech.emit({ type: 'final', text: ' \n ' }));
    await waitFor(() => expect(s.hook.result.current.view.phase).toBe('idle'));
    expect(s.writes()).toEqual([]);
  });

  it('does not start in a session without an agent that runs', async () => {
    const s = setup({ terminals: { s1: [terminal({ kind: 'shell' })] } });
    hold(s);
    await waitFor(() =>
      expect(s.hook.result.current.view).toEqual({ phase: 'error', message: NO_AGENT_MESSAGE }),
    );
    expect(s.speech.speech.start).not.toHaveBeenCalled();
  });

  it('does nothing without a shown session', () => {
    const s = setup();
    let used = true;
    act(() => {
      used = s.hook.result.current.talk({ kind: 'keydown', repeat: false }, null);
    });
    expect(used).toBe(false);
    expect(s.hook.result.current.view).toEqual({ phase: 'idle' });
  });

  it('reports whether a keyup stopped listening', async () => {
    const s = setup();
    let used = true;
    act(() => {
      used = s.hook.result.current.talk({ kind: 'keyup' }, 's1');
    });
    expect(used).toBe(false);
    await listen(s);
    act(() => {
      used = s.hook.result.current.talk({ kind: 'keyup' }, 's1');
    });
    expect(used).toBe(true);
  });

  it('stops when the window loses the focus while the key is held', async () => {
    const s = setup();
    await listen(s);
    act(() => void s.hook.result.current.talk({ kind: 'blur' }, null));
    expect(s.speech.speech.stop).toHaveBeenCalled();
    expect(recorder!.close).toHaveBeenCalled();
  });

  it('clears an error after 5 seconds', async () => {
    vi.useFakeTimers();
    const s = setup({ terminals: {} });
    hold(s);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(s.hook.result.current.view.phase).toBe('error');
    act(() => vi.advanceTimersByTime(4999));
    expect(s.hook.result.current.view.phase).toBe('error');
    act(() => vi.advanceTimersByTime(1));
    expect(s.hook.result.current.view).toEqual({ phase: 'idle' });
  });

  it('clears an error on dismiss', async () => {
    const s = setup({ terminals: {} });
    hold(s);
    await waitFor(() => expect(s.hook.result.current.view.phase).toBe('error'));
    act(() => s.hook.result.current.dismiss());
    expect(s.hook.result.current.view).toEqual({ phase: 'idle' });
  });

  it('cancels the run and closes the recorder when it unmounts', async () => {
    const s = setup();
    await listen(s);
    s.hook.unmount();
    expect(recorder!.close).toHaveBeenCalled();
    expect(s.speech.speech.cancel).toHaveBeenCalled();
  });
});
