import type { SpeechEvent } from '../../../shared/bridge.ts';
import type { Platform } from '../../platform.ts';

/** Shown when the final text comes and the session where listening started has no agent that runs. */
export const NOT_SENT_MESSAGE = 'The agent of this session does not run, so the text was not sent.';

/** Shown when listening would start in a session that has no agent that runs. */
export const NO_AGENT_MESSAGE = 'The agent of this session does not run. Reopen it and try again.';

type SpeechError = Extract<SpeechEvent, { type: 'error' }>;

function isSpeechError(error: unknown): error is SpeechError {
  return (
    typeof error === 'object' && error !== null && (error as { type?: unknown }).type === 'error'
  );
}

/**
 * The message that tells the owner what went wrong with speech to text, and what to do. It
 * takes an error from getUserMedia, an `error` event of the speech engine, or any other error.
 */
export function speechErrorMessage(error: unknown, platform: Platform): string {
  if (isSpeechError(error)) {
    return error.reason === 'download'
      ? `The speech model did not download. ${error.message} Try again.`
      : 'Speech to text stopped. Try again.';
  }
  const name = error instanceof Error || error instanceof DOMException ? error.name : null;
  if (name === 'NotFoundError') return 'No microphone found. Connect a microphone and try again.';
  if (name === 'NotAllowedError') {
    return platform === 'mac'
      ? 'sessionhub has no access to the microphone. Allow it in System Settings, Privacy & Security, Microphone.'
      : 'The system refused access to the microphone. Check the input device in your sound settings.';
  }
  if (error instanceof Error) return error.message;
  return 'Speech to text failed. Try again.';
}
