import { describe, expect, it } from 'vitest';
import { speechErrorMessage } from './errors.ts';

const named = (name: string) => new DOMException('from the browser', name);

describe('speechErrorMessage', () => {
  it('asks for a microphone when none is found', () => {
    expect(speechErrorMessage(named('NotFoundError'), 'other')).toBe(
      'No microphone found. Connect a microphone and try again.',
    );
  });

  it('points to System Settings when macOS refuses the microphone', () => {
    expect(speechErrorMessage(named('NotAllowedError'), 'mac')).toBe(
      'sessionhub has no access to the microphone. Allow it in System Settings, Privacy & Security, Microphone.',
    );
  });

  it('points to the sound settings when another system refuses the microphone', () => {
    expect(speechErrorMessage(named('NotAllowedError'), 'other')).toBe(
      'The system refused access to the microphone. Check the input device in your sound settings.',
    );
  });

  it('says to try again when the speech process fails', () => {
    expect(
      speechErrorMessage(
        { type: 'error', reason: 'engine', message: 'The speech process stopped.' },
        'other',
      ),
    ).toBe('Speech to text stopped. Try again.');
  });

  it('gives the reason of a failed download and says to try again', () => {
    expect(
      speechErrorMessage(
        {
          type: 'error',
          reason: 'download',
          message: 'The file tokens.txt of the model did not match its checksum.',
        },
        'other',
      ),
    ).toBe(
      'The speech model did not download. The file tokens.txt of the model did not match its checksum. Try again.',
    );
  });

  it('gives the message of another error', () => {
    expect(
      speechErrorMessage(new Error('Speech to text is busy in another window.'), 'other'),
    ).toBe('Speech to text is busy in another window.');
  });

  it('gives a general message for a value that is not an error', () => {
    expect(speechErrorMessage(undefined, 'other')).toBe('Speech to text failed. Try again.');
  });
});
