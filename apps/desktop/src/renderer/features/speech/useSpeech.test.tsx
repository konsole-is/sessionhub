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
import { useSpeechController, WAVE_BARS } from './useSpeech.tsx';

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
  close: ReturnType<typeof vi.fn<(done?: () => void) => void>>;
  onSamples: (samples: Float32Array) => void;
  onLevel: (level: number) => void;
} | null = null;

beforeEach(() => {
  recorder = null;
  vi.mocked(openRecorder).mockImplementation(async (onSamples, onLevel) => {
    recorder = { close: vi.fn((done?: () => void) => done?.()), onSamples, onLevel };
    return recorder;
  });
});
afterEach(() => vi.useRealTimers());

const setup = (
  options: {
    sessions?: Session[];
    terminals?: Record<string, Terminal[]>;
    muteOthers?: boolean;
  } = {},
) => {
  const { muteOthers = true } = options;
  const sessions = options.sessions ?? [session({ id: 's1' }), session({ id: 's2' })];
  const terminals = options.terminals ?? {
    s1: [terminal({ id: 't1', sessionId: 's1' })],
    s2: [terminal({ id: 't2', sessionId: 's2' })],
  };
  const bridge = installBridge({
    'config.get': () => ({
      ...defaultConfig(),
      speech: { model: 'parakeet-tdt-0.6b', muteOthers },
    }),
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

/** A block of 50 ms of audio from the recorder, with its level. */
const block = (level = 0) =>
  act(() => {
    recorder!.onSamples(new Float32Array(800));
    recorder!.onLevel(level);
  });

/** Holds the key until the recorder is open, before any audio came. */
const openMicrophone = async (s: Setup, sessionId = 's1') => {
  hold(s, sessionId);
  await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
  await act(async () => s.speech.ready());
  await waitFor(() => expect(recorder).not.toBeNull());
};

/** Holds the key until the first audio came. */
const listen = async (s: Setup, sessionId = 's1') => {
  await openMicrophone(s, sessionId);
  block();
  await waitFor(() => expect(s.hook.result.current.view.phase).toBe('listening'));
};

describe('useSpeechController', () => {
  it('types the cleaned final text into the agent terminal of the session, once', async () => {
    const s = setup();
    await listen(s);
    expect(s.speech.speech.start).toHaveBeenCalledWith('parakeet-tdt-0.6b');
    release(s);
    expect(recorder!.close).toHaveBeenCalled();
    expect(s.speech.speech.stop).toHaveBeenCalled();
    expect(s.hook.result.current.view.phase).toBe('transcribing');
    act(() => s.speech.emit({ type: 'final', text: 'hello\n' }));
    await waitFor(() => expect(s.hook.result.current.view.phase).toBe('idle'));
    expect(s.writes()).toEqual([{ terminalId: 't1', data: 'hello ' }]);
  });

  it('sends the audio of the recorder to the engine', async () => {
    const s = setup();
    await listen(s);
    const samples = new Float32Array(4);
    act(() => recorder!.onSamples(samples));
    expect(s.speech.speech.pushAudio).toHaveBeenCalledWith(samples);
  });

  it('shows starting while the microphone is open and no audio came yet', async () => {
    const s = setup();
    await openMicrophone(s);
    expect(s.hook.result.current.view.phase).toBe('starting');
    block(0.25);
    expect(s.hook.result.current.view).toMatchObject({ phase: 'listening', levels: [0.25] });
  });

  it('shows listening at once when audio came before the recorder was handed over', async () => {
    vi.mocked(openRecorder).mockImplementationOnce(async (onSamples, onLevel) => {
      onSamples(new Float32Array(800));
      onLevel(0.5);
      recorder = { close: vi.fn((done?: () => void) => done?.()), onSamples, onLevel };
      return recorder;
    });
    const s = setup();
    hold(s);
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    await act(async () => s.speech.ready());
    await waitFor(() =>
      expect(s.hook.result.current.view).toMatchObject({ phase: 'listening', levels: [0.5] }),
    );
  });

  it('keeps the levels of the last 48 blocks, oldest first', async () => {
    const s = setup();
    await listen(s);
    for (let i = 1; i <= 49; i++) block(i / 100);
    const view = s.hook.result.current.view;
    if (view.phase !== 'listening') throw new Error(view.phase);
    expect(view.levels).toHaveLength(WAVE_BARS);
    expect(WAVE_BARS).toBe(48);
    expect(view.levels.at(0)).toBe(0.02);
    expect(view.levels.slice(-2)).toEqual([0.48, 0.49]);
  });

  it('counts the seconds of audio that came', async () => {
    const s = setup();
    await listen(s);
    for (let i = 0; i < 39; i++) block();
    expect(s.hook.result.current.view).toMatchObject({ phase: 'listening', seconds: 2 });
  });

  it('keeps the levels of the moment of stop while transcribing', async () => {
    const s = setup();
    await listen(s);
    block(0.7);
    release(s);
    expect(s.hook.result.current.view).toEqual({ phase: 'transcribing', levels: [0, 0.7] });
  });

  it('closes a late draft recorder without cancelling the next recording', async () => {
    const s = setup();
    const draft = vi.fn();
    const closed = vi.fn();
    const opening = Promise.withResolvers<{ close: () => void }>();
    vi.mocked(openRecorder).mockReturnValueOnce(opening.promise);
    act(() => void s.hook.result.current.talk({ kind: 'click' }, draft));
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    await act(async () => s.speech.ready());
    act(() => s.hook.result.current.cancelDraft(draft));
    s.speech.speech.start.mockClear();
    await listen(s);
    s.speech.speech.cancel.mockClear();
    await act(async () => opening.resolve({ close: closed }));
    expect(closed).toHaveBeenCalled();
    expect(s.speech.speech.cancel).not.toHaveBeenCalled();
    expect(s.hook.result.current.view.phase).toBe('listening');
  });

  it('cancels and types nothing on a stop before the first audio', async () => {
    const s = setup();
    await openMicrophone(s);
    release(s);
    expect(recorder!.close).toHaveBeenCalled();
    expect(s.speech.speech.cancel).toHaveBeenCalled();
    expect(s.speech.speech.stop).not.toHaveBeenCalled();
    expect(s.hook.result.current.view.phase).toBe('idle');
  });

  it('keeps the only block of a short press when it arrives on release', async () => {
    const s = setup();
    await openMicrophone(s);
    let finish: (() => void) | undefined;
    recorder!.close.mockImplementationOnce((done) => {
      finish = done;
    });
    release(s);
    expect(s.speech.speech.cancel).not.toHaveBeenCalled();
    expect(s.speech.speech.stop).not.toHaveBeenCalled();
    act(() => {
      recorder!.onSamples(new Float32Array([1, 2]));
      recorder!.onLevel(0.5);
      finish?.();
    });
    expect(s.speech.speech.pushAudio.mock.calls).toEqual([[new Float32Array([1, 2])]]);
    expect(s.speech.speech.stop).toHaveBeenCalledOnce();
    act(() => s.speech.emit({ type: 'final', text: 'short' }));
    await waitFor(() => expect(s.writes()).toEqual([{ terminalId: 't1', data: 'short ' }]));
  });

  it('cannot finish a cancelled recording after its window closed during the drain', async () => {
    const s = setup();
    await listen(s);
    let finish: (() => void) | undefined;
    recorder!.close.mockImplementationOnce((done) => {
      finish = done;
    });
    release(s);
    s.hook.unmount();
    finish?.();
    expect(s.speech.speech.cancel).toHaveBeenCalled();
    expect(s.speech.speech.stop).not.toHaveBeenCalled();
  });

  it('types into the session where listening started after the owner moved to another', async () => {
    const s = setup();
    act(() => void s.hook.result.current.talk({ kind: 'click' }, 's1'));
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    await act(async () => s.speech.ready());
    await waitFor(() => expect(recorder).not.toBeNull());
    block();
    expect(s.hook.result.current.view.phase).toBe('listening');
    expect(s.hook.result.current.target).toBe('s1');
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
    expect(s.hook.result.current.target).toBe('s1');
  });

  it('aborts microphone setup when the engine fails to load', async () => {
    const s = setup();
    const opening = Promise.withResolvers<{ close: () => void }>();
    vi.mocked(openRecorder).mockReturnValueOnce(opening.promise);
    hold(s);
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    await act(async () => s.speech.ready());
    const signal = vi.mocked(openRecorder).mock.calls.at(-1)?.[3];
    act(() => s.speech.emit({ type: 'error', reason: 'engine', message: 'load failed' }));
    expect(signal?.aborted).toBe(true);
    expect(s.hook.result.current.view.phase).toBe('error');
    await act(async () => opening.reject(new Error('aborted')));
    expect(s.writes()).toEqual([]);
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

  it('silences other apps before the microphone opens, and brings them back after it closes', async () => {
    const s = setup();
    const mute = s.speech.speech.muteOthers;
    await listen(s);
    expect(mute.mock.calls).toEqual([[true]]);
    expect(mute.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(openRecorder).mock.invocationCallOrder.at(-1)!,
    );
    release(s);
    expect(s.hook.result.current.view.phase).toBe('transcribing');
    expect(mute.mock.calls).toEqual([[true], [false]]);
    expect(recorder!.close.mock.invocationCallOrder[0]).toBeLessThan(
      mute.mock.invocationCallOrder[1]!,
    );
  });

  it('opens no microphone and brings other apps back when the key goes up during the mute', async () => {
    const s = setup();
    const muted = Promise.withResolvers<void>();
    s.speech.speech.muteOthers.mockReturnValueOnce(muted.promise);
    hold(s);
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    await act(async () => s.speech.ready());
    await waitFor(() => expect(s.speech.speech.muteOthers).toHaveBeenCalledWith(true));
    release(s);
    await act(async () => muted.resolve());
    expect(s.speech.speech.muteOthers).toHaveBeenLastCalledWith(false);
    expect(recorder).toBeNull();
  });

  describe('when the key goes up while the system opens the microphone', () => {
    const tapDuringOpen = async (s: Setup) => {
      const opening = Promise.withResolvers<never>();
      vi.mocked(openRecorder).mockReturnValueOnce(opening.promise);
      hold(s);
      await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
      await act(async () => s.speech.ready());
      await waitFor(() => expect(openRecorder).toHaveBeenCalled());
      release(s);
      return () => act(async () => opening.reject(new DOMException('aborted', 'AbortError')));
    };

    it('brings other apps back only once the microphone is closed again', async () => {
      const s = setup();
      const closed = await tapDuringOpen(s);
      expect(s.speech.speech.muteOthers.mock.calls).toEqual([[true]]);
      await closed();
      expect(s.speech.speech.muteOthers.mock.calls).toEqual([[true], [false]]);
    });

    it('leaves other apps silent for a dictation that started in the meantime', async () => {
      const s = setup();
      const closed = await tapDuringOpen(s);
      s.speech.speech.start.mockClear();
      await listen(s);
      await closed();
      expect(s.speech.speech.muteOthers.mock.calls).toEqual([[true], [true]]);
      release(s);
      expect(s.speech.speech.muteOthers.mock.calls).toEqual([[true], [true], [false]]);
    });

    it.each([
      ['first', [0, 1]],
      ['last', [1, 0]],
    ])('waits for both microphones after two taps, when the first closes %s', async (_, order) => {
      const s = setup();
      const closed = [await tapDuringOpen(s)];
      s.speech.speech.start.mockClear();
      vi.mocked(openRecorder).mockClear();
      closed.push(await tapDuringOpen(s));
      await closed[order[0]!]!();
      expect(s.speech.speech.muteOthers.mock.calls).toEqual([[true], [true]]);
      await closed[order[1]!]!();
      expect(s.speech.speech.muteOthers.mock.calls).toEqual([[true], [true], [false]]);
    });

    it('waits for the first microphone when a later dictation ends before it closes', async () => {
      const s = setup();
      const closed = await tapDuringOpen(s);
      s.speech.speech.start.mockClear();
      await listen(s);
      release(s);
      expect(s.speech.speech.muteOthers.mock.calls).toEqual([[true], [true]]);
      await closed();
      expect(s.speech.speech.muteOthers.mock.calls).toEqual([[true], [true], [false]]);
    });
  });

  it('brings other apps back when the microphone fails', async () => {
    const s = setup();
    vi.mocked(openRecorder).mockRejectedValueOnce(new DOMException('no', 'NotFoundError'));
    hold(s);
    await waitFor(() => expect(s.speech.speech.start).toHaveBeenCalled());
    await act(async () => s.speech.ready());
    await waitFor(() => expect(s.hook.result.current.view.phase).toBe('error'));
    expect(s.speech.speech.muteOthers.mock.calls).toEqual([[true], [false]]);
  });

  it('listens also when the mute fails', async () => {
    const s = setup();
    s.speech.speech.muteOthers.mockRejectedValueOnce(new Error('no answer'));
    await listen(s);
    expect(s.hook.result.current.view.phase).toBe('listening');
  });

  it('leaves other apps alone when the setting is off', async () => {
    const s = setup({ muteOthers: false });
    await listen(s);
    release(s);
    expect(s.speech.speech.muteOthers).not.toHaveBeenCalled();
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

  it('does not type when the controller unmounts while checking the target', async () => {
    const s = setup();
    await listen(s);
    release(s);
    act(() => s.speech.emit({ type: 'final', text: 'late' }));
    s.hook.unmount();
    await act(async () => {});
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

  it('cancels the run and closes the recorder when the window closes to the tray', async () => {
    const s = setup();
    await listen(s);
    act(() => s.hideWindow());
    expect(recorder!.close).toHaveBeenCalled();
    expect(s.speech.speech.cancel).toHaveBeenCalled();
    expect(s.hook.result.current.view).toEqual({ phase: 'idle' });
  });
});
