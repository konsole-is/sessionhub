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

/** A terminal session id or a callback that inserts text in one draft. */
export type SpeechTarget = string | ((text: string) => void);

export interface SpeechController {
  view: SpeechView;
  target: SpeechTarget | null;
  /** Returns whether the input started or stopped a run, so the terminal can skip that key. */
  talk(input: TalkInput, target: SpeechTarget | null): boolean;
  cancelDraft(target: (text: string) => void): void;
  /** Clears an error. An error also clears by itself after 5 seconds. */
  dismiss(): void;
}

const ERROR_MS = 5000;
const idle: SpeechView = { phase: 'idle' };

interface Run {
  target: SpeechTarget;
  /** The agent terminal that the final text goes to, found when the run starts. */
  terminalId: string | null;
  stage: 'starting' | 'listening' | 'draining' | 'transcribing' | 'typing';
  recorder: Recorder | null;
  opening: AbortController;
  /** Whether audio came from the microphone. */
  heard: boolean;
  levels: number[];
  /** The samples that came from the microphone. */
  samples: number;
  /** Whether the system opens the microphone now. An abort does not stop that. */
  acquiring: boolean;
  ended: boolean;
}

const ignore = () => {};

async function agentTerminal(sessionId: string): Promise<string | null> {
  const terminals = await request('terminals.list', { sessionId });
  return terminals.find((terminal) => terminal.kind === 'agent' && terminal.alive)?.id ?? null;
}

/** Runs one dictation at a time and delivers the result only to its original target. */
export function useSpeechController(): SpeechController {
  const client = useQueryClient();
  const [state, setState] = useState<{ view: SpeechView; target: SpeechTarget | null }>({
    view: idle,
    target: null,
  });
  const holding = useRef<Holding>(null);
  const current = useRef<Run | null>(null);
  /** The runs that silenced the other apps and whose microphone can still be open. */
  const silencers = useRef(new Set<Run>());

  const show = useCallback((run: Run, view: SpeechView) => {
    if (current.current === run) setState({ view, target: run.target });
  }, []);

  /** Call it when the microphone of the run closes. The other apps play again after the last one. */
  const unmuteOthers = useCallback((run: Run) => {
    if (run.acquiring || !silencers.current.delete(run) || silencers.current.size > 0) return;
    void bridge().speech.muteOthers(false).catch(ignore);
  }, []);

  const end = useCallback(
    (run: Run, view: SpeechView) => {
      if (run.ended) return;
      run.ended = true;
      run.opening.abort();
      run.recorder?.close();
      run.recorder = null;
      unmuteOthers(run);
      if (current.current !== run) return;
      current.current = null;
      holding.current = null;
      setState({ view, target: view.phase === 'error' ? run.target : null });
    },
    [unmuteOthers],
  );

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
        if (typeof run.target === 'string') {
          run.terminalId = await agentTerminal(run.target);
          if (run.ended) return;
          if (!run.terminalId) return end(run, { phase: 'error', message: NO_AGENT_MESSAGE });
        }
        if (!(await speech.requestMicrophone()))
          throw new DOMException('The system refused the microphone.', 'NotAllowedError');
        if (run.ended) return;
        const config = await client.ensureQueryData(configQuery);
        if (run.ended) return;
        await speech.start(config.speech.model);
        // A release can race the arrival of the audio port.
        if (run.ended) {
          if (!current.current) void speech.cancel().catch(ignore);
          return;
        }
        // A daemon from before the setting leaves it out.
        if (config.speech.muteOthers !== false) {
          silencers.current.add(run);
          // A headset changes to call mode when the microphone opens, so the mute comes first.
          await speech.muteOthers(true).catch(ignore);
          if (run.ended) return;
        }
        run.acquiring = true;
        const recorder = await openRecorder(
          (samples) => {
            if (run.ended || run.stage === 'transcribing') return;
            speech.pushAudio(samples);
            run.samples += samples.length;
          },
          (level) => {
            run.heard = true;
            run.levels = [...run.levels, level].slice(-WAVE_BARS);
            if (run.recorder) showListening(run);
          },
          navigator.mediaDevices,
          run.opening.signal,
        ).finally(() => {
          run.acquiring = false;
          if (run.ended) unmuteOthers(run);
        });
        if (run.ended) {
          recorder.close();
          return;
        }
        run.recorder = recorder;
        if (run.heard) showListening(run);
      } catch (error) {
        if (run.ended) return;
        void speech.cancel().catch(ignore);
        fail(run, error);
      }
    },
    [client, end, fail, showListening, unmuteOthers],
  );

  const type = useCallback(
    async (run: Run, text: string) => {
      run.stage = 'typing';
      if (typeof run.target === 'function') {
        const cleaned = cleanDictation(text);
        if (cleaned) run.target(cleaned);
        return end(run, idle);
      }
      const data = dictationInput(text);
      if (!data || !run.terminalId) return end(run, idle);
      try {
        const sessions = client.getQueryData<Session[]>(keys.sessions);
        const session = sessions?.find((each) => each.id === run.target);
        const live =
          session && isLive(session) && (await agentTerminal(run.target)) === run.terminalId;
        if (run.ended) return;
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
    (target: SpeechTarget) => {
      const run: Run = {
        target,
        terminalId: null,
        stage: 'starting',
        recorder: null,
        opening: new AbortController(),
        heard: false,
        levels: [],
        samples: 0,
        acquiring: false,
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
    if (!run.recorder) {
      end(run, idle);
      void speech.cancel().catch(ignore);
      return;
    }
    run.stage = 'draining';
    run.recorder.close(() => {
      if (run.ended) return;
      run.recorder = null;
      if (!run.heard) {
        end(run, idle);
        void speech.cancel().catch(ignore);
        return;
      }
      run.stage = 'transcribing';
      show(run, { phase: 'transcribing', levels: run.levels });
      speech.stop().catch((error: unknown) => fail(run, error));
    });
    unmuteOthers(run);
  }, [end, fail, show, unmuteOthers]);

  const cancelDraft = useCallback(
    (target: (text: string) => void) => {
      const run = current.current;
      if (run?.target !== target) return;
      end(run, idle);
      void bridge().speech.cancel().catch(ignore);
    },
    [end],
  );

  const talk = useCallback(
    (input: TalkInput, target: SpeechTarget | null) => {
      const next = nextTalk(holding.current, input);
      if (next.command === 'start' && (!target || current.current)) return false;
      holding.current = next.holding;
      if (next.command === 'start') start(target!);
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
          if (run.stage === 'transcribing') void type(run, event.text);
        } else fail(run, event);
      }),
    [fail, show, type],
  );

  // A window that closes leaves no microphone open and no run in the engine.
  useEffect(() => {
    const cancel = () => {
      const run = current.current;
      if (!run) return;
      end(run, idle);
      void bridge().speech.cancel().catch(ignore);
    };
    const off = bridge().appWindow.onHide(cancel);
    return () => {
      off();
      cancel();
    };
  }, [end]);

  const shown = state.view;
  useEffect(() => {
    if (shown.phase !== 'error') return;
    const timer = setTimeout(
      () => setState((now) => (now.view === shown ? { view: idle, target: null } : now)),
      ERROR_MS,
    );
    return () => clearTimeout(timer);
  }, [shown]);

  const dismiss = useCallback(
    () => setState((now) => (now.view.phase === 'error' ? { view: idle, target: null } : now)),
    [],
  );

  return useMemo(
    () => ({ view: state.view, target: state.target, talk, cancelDraft, dismiss }),
    [state, talk, cancelDraft, dismiss],
  );
}

const pick = ({ received, total }: { received: number; total: number }) => ({ received, total });

export const SpeechContext = createContext<SpeechController | null>(null);

/** The speech controller of the window. Null outside a SpeechContext. */
export function useSpeech(): SpeechController | null {
  return useContext(SpeechContext);
}
