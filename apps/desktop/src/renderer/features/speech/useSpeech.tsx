import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Session } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';
import { isLive } from '../../components/sessionState.ts';
import { platform } from '../../platform.ts';
import { dictationInput } from './clean-text.ts';
import { NOT_SENT_MESSAGE, NO_AGENT_MESSAGE, speechErrorMessage } from './errors.ts';
import { nextTalk, type Holding, type TalkInput } from './push-to-talk.ts';
import { openRecorder, type Recorder } from './recorder.ts';

/** What the owner sees of speech to text. */
export type SpeechView =
  | { phase: 'idle' }
  /** Before the engine takes audio, when no download runs. */
  | { phase: 'starting' }
  | { phase: 'downloading'; received: number; total: number }
  | { phase: 'listening'; text: string; level: number }
  | { phase: 'transcribing'; text: string }
  | { phase: 'error'; message: string };

export interface SpeechController {
  view: SpeechView;
  /** The session of the run, or of the error shown. Null when idle. */
  sessionId: string | null;
  /**
   * Starts or stops listening. A start goes to the session called sessionId, and does nothing
   * without one or while another run is open. Returns whether the input started or stopped a
   * run, so a keyup that did is kept from the terminal.
   */
  talk(input: TalkInput, sessionId: string | null): boolean;
  /** Clears an error. An error also clears by itself after 5 seconds. */
  dismiss(): void;
}

const ERROR_MS = 5000;
const idle: SpeechView = { phase: 'idle' };

interface Run {
  sessionId: string;
  /** The agent terminal that the final text goes to, found when the run starts. */
  terminalId: string | null;
  stage: 'starting' | 'listening' | 'transcribing' | 'typing';
  recorder: Recorder | null;
  text: string;
  ended: boolean;
}

const ignore = () => {};

async function agentTerminal(sessionId: string): Promise<string | null> {
  const terminals = await request('terminals.list', { sessionId });
  return terminals.find((terminal) => terminal.kind === 'agent' && terminal.alive)?.id ?? null;
}

/**
 * Runs speech to text for the window: one run at a time. A run records the microphone, shows
 * the live text, and types the cleaned final text, without Enter, into the agent terminal of
 * the session where it started. That session gets the text also when the owner moved to
 * another one. When its agent no longer runs, nothing is typed, and the view says so.
 */
export function useSpeechController(): SpeechController {
  const client = useQueryClient();
  const [state, setState] = useState<{ view: SpeechView; sessionId: string | null }>({
    view: idle,
    sessionId: null,
  });
  const holding = useRef<Holding>(null);
  const current = useRef<Run | null>(null);

  const show = useCallback((run: Run, view: SpeechView) => {
    if (current.current === run) setState({ view, sessionId: run.sessionId });
  }, []);

  const end = useCallback((run: Run, view: SpeechView) => {
    if (run.ended) return;
    run.ended = true;
    run.recorder?.close();
    run.recorder = null;
    if (current.current !== run) return;
    current.current = null;
    holding.current = null;
    setState({ view, sessionId: view.phase === 'error' ? run.sessionId : null });
  }, []);

  const fail = useCallback(
    (run: Run, error: unknown) =>
      end(run, { phase: 'error', message: speechErrorMessage(error, platform) }),
    [end],
  );

  const begin = useCallback(
    async (run: Run) => {
      const speech = bridge().speech;
      try {
        run.terminalId = await agentTerminal(run.sessionId);
        if (run.ended) return;
        if (!run.terminalId) return end(run, { phase: 'error', message: NO_AGENT_MESSAGE });
        if (!(await speech.requestMicrophone()))
          throw new DOMException('The system refused the microphone.', 'NotAllowedError');
        if (run.ended) return;
        const config = await client.ensureQueryData({
          queryKey: keys.config,
          queryFn: () => request('config.get', {}),
        });
        if (run.ended) return;
        await speech.start(config.speech.model);
        // A release that came just before the engine took audio left a run open there.
        if (run.ended) return void speech.cancel().catch(ignore);
        const recorder = await openRecorder(
          (samples) => speech.pushAudio(samples),
          (level) => {
            if (run.stage === 'listening') show(run, { phase: 'listening', text: run.text, level });
          },
        );
        if (run.ended) {
          recorder.close();
          return void speech.cancel().catch(ignore);
        }
        run.recorder = recorder;
        run.stage = 'listening';
        show(run, { phase: 'listening', text: run.text, level: 0 });
      } catch (error) {
        if (run.ended) return;
        void speech.cancel().catch(ignore);
        fail(run, error);
      }
    },
    [client, end, fail, show],
  );

  const type = useCallback(
    async (run: Run, text: string) => {
      run.stage = 'typing';
      const data = dictationInput(text);
      if (!data || !run.terminalId) return end(run, idle);
      try {
        const sessions = client.getQueryData<Session[]>(keys.sessions);
        const session = sessions?.find((each) => each.id === run.sessionId);
        const live =
          session && isLive(session) && (await agentTerminal(run.sessionId)) === run.terminalId;
        if (!live) return end(run, { phase: 'error', message: NOT_SENT_MESSAGE });
        await request('terminals.write', { terminalId: run.terminalId, data });
        end(run, idle);
      } catch (error) {
        fail(run, error);
      }
    },
    [client, end, fail],
  );

  const start = useCallback(
    (sessionId: string) => {
      const run: Run = {
        sessionId,
        terminalId: null,
        stage: 'starting',
        recorder: null,
        text: '',
        ended: false,
      };
      current.current = run;
      show(run, { phase: 'starting' });
      void begin(run);
    },
    [begin, show],
  );

  const stop = useCallback(() => {
    const run = current.current;
    if (!run) return;
    const speech = bridge().speech;
    if (run.stage === 'starting') {
      end(run, idle);
      void speech.cancel().catch(ignore);
    } else if (run.stage === 'listening') {
      run.recorder?.close();
      run.recorder = null;
      run.stage = 'transcribing';
      show(run, { phase: 'transcribing', text: run.text });
      speech.stop().catch((error: unknown) => fail(run, error));
    }
  }, [end, fail, show]);

  const talk = useCallback(
    (input: TalkInput, sessionId: string | null) => {
      const next = nextTalk(holding.current, input);
      if (next.command === 'start' && (!sessionId || current.current)) return false;
      holding.current = next.holding;
      if (next.command === 'start') start(sessionId!);
      else if (next.command === 'stop') stop();
      return next.command !== null;
    },
    [start, stop],
  );

  useEffect(
    () =>
      bridge().speech.onEvent((event) => {
        const run = current.current;
        if (!run) return;
        if (event.type === 'downloading') {
          if (run.stage === 'starting') show(run, { phase: 'downloading', ...pick(event) });
        } else if (event.type === 'partial') {
          if (run.stage !== 'listening' && run.stage !== 'transcribing') return;
          run.text = event.text;
          setState((shown) =>
            shown.view.phase === 'listening' || shown.view.phase === 'transcribing'
              ? { ...shown, view: { ...shown.view, text: event.text } }
              : shown,
          );
        } else if (event.type === 'final') {
          if (run.stage === 'transcribing') void type(run, event.text);
        } else fail(run, event);
      }),
    [fail, show, type],
  );

  // A window that closes leaves no microphone open and no run in the engine.
  useEffect(
    () => () => {
      const run = current.current;
      if (!run) return;
      end(run, idle);
      void bridge().speech.cancel().catch(ignore);
    },
    [end],
  );

  const shown = state.view;
  useEffect(() => {
    if (shown.phase !== 'error') return;
    const timer = setTimeout(
      () => setState((now) => (now.view === shown ? { view: idle, sessionId: null } : now)),
      ERROR_MS,
    );
    return () => clearTimeout(timer);
  }, [shown]);

  const dismiss = useCallback(
    () => setState((now) => (now.view.phase === 'error' ? { view: idle, sessionId: null } : now)),
    [],
  );

  return useMemo(
    () => ({ view: state.view, sessionId: state.sessionId, talk, dismiss }),
    [state, talk, dismiss],
  );
}

const pick = ({ received, total }: { received: number; total: number }) => ({ received, total });

export const SpeechContext = createContext<SpeechController | null>(null);

/** The speech controller of the window. Null outside a SpeechContext. */
export function useSpeech(): SpeechController | null {
  return useContext(SpeechContext);
}
