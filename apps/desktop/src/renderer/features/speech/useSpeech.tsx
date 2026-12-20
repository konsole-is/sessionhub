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
import { configQuery, keys } from '../../api/queries.ts';
import { isLive } from '../../components/sessionState.ts';
import { platform } from '../../platform.ts';
import { cleanDictation, dictationInput } from './clean-text.ts';
import { NOT_SENT_MESSAGE, NO_AGENT_MESSAGE, speechErrorMessage } from './errors.ts';
import { nextTalk, type Holding, type TalkInput } from './push-to-talk.ts';
import { openRecorder, type Recorder } from './recorder.ts';

/** The number of levels that the waveform shows. */
export const WAVE_BARS = 48;

const SAMPLE_RATE = 16000;

/**
 * What the owner sees of speech to text. `levels` holds the loudness, from 0 to 1, of the last
 * `WAVE_BARS` blocks of audio, oldest first. `seconds` counts the audio that came, rounded down.
 */
export type SpeechView =
  | { phase: 'idle' }
  /** Before the first audio from the microphone, when no download runs. */
  | { phase: 'starting' }
  | { phase: 'downloading'; received: number; total: number }
  | { phase: 'listening'; levels: number[]; seconds: number }
  | { phase: 'transcribing'; levels: number[] }
  | { phase: 'error'; message: string };

export interface SpeechController {
  view: SpeechView;
  /** The session or draft that owns the run or error. Null when idle. */
  sessionId: string | null;
  /**
   * With onTranscript, sessionId identifies a draft that receives the cleaned text. Otherwise
   * the text goes to the agent terminal of that session. A start does nothing
   * without one or while another run is open. Returns whether the input started or stopped a
   * run, so a keyup that did is kept from the terminal.
   */
  talk(input: TalkInput, sessionId: string | null, onTranscript?: (text: string) => void): boolean;
  /** Discards a draft recording, including a pending transcript, if this draft owns it. */
  cancel?(draftId: string): void;
  /** Clears an error. An error also clears by itself after 5 seconds. */
  dismiss(): void;
}

const ERROR_MS = 5000;
const idle: SpeechView = { phase: 'idle' };

interface Run {
  onTranscript?: (text: string) => void;
  sessionId: string;
  /** The agent terminal that the final text goes to, found when the run starts. */
  terminalId: string | null;
  stage: 'starting' | 'listening' | 'transcribing' | 'typing';
  recorder: Recorder | null;
  /** Whether audio came from the microphone. */
  heard: boolean;
  levels: number[];
  /** The samples that came from the microphone. */
  samples: number;
  ended: boolean;
}

const ignore = () => {};

async function agentTerminal(sessionId: string): Promise<string | null> {
  const terminals = await request('terminals.list', { sessionId });
  return terminals.find((terminal) => terminal.kind === 'agent' && terminal.alive)?.id ?? null;
}

/**
 * Runs one dictation at a time for the window. A terminal run records the microphone, shows
 * its loudness, and types the cleaned final text, without Enter, into the agent terminal of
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

  /** Shows the levels of a run whose microphone is open and has given audio. */
  const showListening = useCallback(
    (run: Run) => {
      if (run.stage === 'starting') run.stage = 'listening';
      if (run.stage !== 'listening') return;
      const seconds = Math.floor(run.samples / SAMPLE_RATE);
      show(run, { phase: 'listening', levels: run.levels, seconds });
    },
    [show],
  );

  const fail = useCallback(
    (run: Run, error: unknown) =>
      end(run, { phase: 'error', message: speechErrorMessage(error, platform) }),
    [end],
  );

  const begin = useCallback(
    async (run: Run) => {
      const speech = bridge().speech;
      try {
        if (!run.onTranscript) {
          run.terminalId = await agentTerminal(run.sessionId);
          if (run.ended) return;
          if (!run.terminalId) return end(run, { phase: 'error', message: NO_AGENT_MESSAGE });
        }
        if (!(await speech.requestMicrophone()))
          throw new DOMException('The system refused the microphone.', 'NotAllowedError');
        if (run.ended) return;
        const config = await client.ensureQueryData(configQuery);
        if (run.ended) return;
        await speech.start(config.speech.model);
        // A release that came just before the engine took audio left a run open there.
        if (run.ended) return void speech.cancel().catch(ignore);
        const recorder = await openRecorder(
          (samples) => {
            speech.pushAudio(samples);
            run.samples += samples.length;
          },
          (level) => {
            run.heard = true;
            run.levels = [...run.levels, level].slice(-WAVE_BARS);
            if (run.recorder) showListening(run);
          },
        );
        if (run.ended) {
          recorder.close();
          return void speech.cancel().catch(ignore);
        }
        run.recorder = recorder;
        if (run.heard) showListening(run);
      } catch (error) {
        if (run.ended) return;
        void speech.cancel().catch(ignore);
        fail(run, error);
      }
    },
    [client, end, fail, showListening],
  );

  const deliver = useCallback(
    async (run: Run, text: string) => {
      if (run.onTranscript) {
        const cleaned = cleanDictation(text);
        end(run, idle);
        if (cleaned) run.onTranscript(cleaned);
        return;
      }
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
    (sessionId: string, onTranscript?: (text: string) => void) => {
      const run: Run = {
        onTranscript,
        sessionId,
        terminalId: null,
        stage: 'starting',
        recorder: null,
        heard: false,
        levels: [],
        samples: 0,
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
      show(run, { phase: 'transcribing', levels: run.levels });
      speech.stop().catch((error: unknown) => fail(run, error));
    }
  }, [end, fail, show]);

  const cancel = useCallback(
    (draftId: string) => {
      const run = current.current;
      if (!run?.onTranscript || run.sessionId !== draftId) return;
      end(run, idle);
      void bridge().speech.cancel().catch(ignore);
    },
    [end],
  );

  const talk = useCallback(
    (input: TalkInput, sessionId: string | null, onTranscript?: (text: string) => void) => {
      const run = current.current;
      if (run && (run.onTranscript || onTranscript) && run.sessionId !== sessionId) return false;
      const next = nextTalk(holding.current, input);
      if (next.command === 'start' && (!sessionId || current.current)) return false;
      holding.current = next.holding;
      if (next.command === 'start') start(sessionId!, onTranscript);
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
        } else if (event.type === 'final') {
          if (run.stage === 'transcribing') void deliver(run, event.text);
        } else fail(run, event);
      }),
    [deliver, fail, show],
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
    () => ({ view: state.view, sessionId: state.sessionId, talk, cancel, dismiss }),
    [state, talk, cancel, dismiss],
  );
}

const pick = ({ received, total }: { received: number; total: number }) => ({ received, total });

export const SpeechContext = createContext<SpeechController | null>(null);

/** The speech controller of the window. Null outside a SpeechContext. */
export function useSpeech(): SpeechController | null {
  return useContext(SpeechContext);
}
