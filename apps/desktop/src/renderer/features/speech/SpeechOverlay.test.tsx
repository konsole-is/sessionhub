import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { MicButton } from './MicButton.tsx';
import { SpeechControls } from './SpeechControls.tsx';
import { SpeechOverlay } from './SpeechOverlay.tsx';
import { SpeechContext, type SpeechController, type SpeechView } from './useSpeech.tsx';

const render = (view: SpeechView, sessionId: string | null = 's1', shown = 's1') => {
  installBridge({ 'config.get': () => defaultConfig() });
  const controller: SpeechController = {
    view,
    sessionId,
    talk: vi.fn(() => true),
    dismiss: vi.fn(),
  };
  renderWithQueries(
    <SpeechContext value={controller}>
      <MicButton sessionId={shown} />
      <SpeechOverlay sessionId={shown} />
    </SpeechContext>,
  );
  return { controller, user: userEvent.setup() };
};

/** The bars of the waveform, from left to right. */
const waveBars = (meter: HTMLElement) =>
  Array.from(meter.querySelectorAll<HTMLElement>('[data-bar]'));

describe('SpeechOverlay', () => {
  it('shows nothing when idle', () => {
    render({ phase: 'idle' }, null);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows that it starts', () => {
    render({ phase: 'starting' });
    expect(screen.getByRole('status')).toHaveTextContent('Starting');
  });

  it('shows the download with its percentage', () => {
    render({ phase: 'downloading', received: 145, total: 290 });
    expect(screen.getByRole('status')).toHaveTextContent('Downloading the speech model');
    expect(screen.getByRole('status')).toHaveTextContent('50%');
    expect(screen.getByRole('progressbar', { name: 'Download' })).toHaveAttribute(
      'aria-valuenow',
      '50',
    );
  });

  it('shows 0% before the size of the download is known', () => {
    render({ phase: 'downloading', received: 0, total: 0 });
    expect(screen.getByRole('status')).toHaveTextContent('0%');
  });

  it('shows the levels as 48 bars, the newest at the right, while it listens', () => {
    render({ phase: 'listening', levels: [0.2, 0.4], seconds: 0 });
    expect(screen.getByRole('status')).toHaveTextContent('Listening');
    const meter = screen.getByRole('meter', { name: 'Microphone level' });
    expect(meter).toHaveAttribute('aria-valuenow', '40');
    const bars = waveBars(meter);
    expect(bars).toHaveLength(48);
    expect(bars.slice(0, 46).every((bar) => bar.dataset.level === undefined)).toBe(true);
    expect(bars.slice(46).map((bar) => bar.dataset.level)).toEqual(['0.2', '0.4']);
  });

  it('marks only the bars of sound, so that only they are red', () => {
    render({ phase: 'listening', levels: [0.01, 0.5], seconds: 0 });
    const bars = waveBars(screen.getByRole('meter', { name: 'Microphone level' }));
    expect(bars.filter((bar) => 'sound' in bar.dataset).map((bar) => bar.dataset.level)).toEqual([
      '0.5',
    ]);
  });

  it('shows the time of the recording as minutes and seconds', () => {
    render({ phase: 'listening', levels: [], seconds: 65 });
    expect(screen.getByText('1:05')).toBeInTheDocument();
  });

  it('keeps the bars and shows no time while it transcribes', () => {
    render({ phase: 'transcribing', levels: [0.3] });
    expect(screen.getByRole('status')).toHaveTextContent('Transcribing');
    expect(
      waveBars(screen.getByRole('meter', { name: 'Microphone level' })).at(-1),
    ).toHaveAttribute('data-level', '0.3');
    expect(screen.queryByText(/^\d+:\d\d$/)).not.toBeInTheDocument();
  });

  it('shows an error with a Dismiss button', async () => {
    const { controller, user } = render({ phase: 'error', message: 'No microphone found.' });
    expect(screen.getByRole('alert')).toHaveTextContent('No microphone found.');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(controller.dismiss).toHaveBeenCalled();
  });

  it('shows nothing for a run of another session', () => {
    render({ phase: 'listening', levels: [0.5], seconds: 3 }, 's2', 's1');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
  });
});

describe('MicButton', () => {
  it('starts listening on a click, for its session', async () => {
    const { controller, user } = render({ phase: 'idle' }, null);
    const button = screen.getByRole('button', { name: 'Start listening' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await user.click(button);
    expect(controller.talk).toHaveBeenCalledWith({ kind: 'click' }, 's1');
  });

  it('names the shortcut in its title', () => {
    render({ phase: 'idle' }, null);
    expect(screen.getByRole('button', { name: 'Start listening' })).toHaveAttribute(
      'title',
      'Start listening (Alt V)',
    );
  });

  it('stops listening on a click while it listens', async () => {
    const { controller, user } = render({ phase: 'listening', levels: [], seconds: 0 });
    const button = screen.getByRole('button', { name: 'Stop listening' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    await user.click(button);
    expect(controller.talk).toHaveBeenCalledWith({ kind: 'click' }, 's1');
  });

  it('shows the state of the run of its session', () => {
    render({ phase: 'downloading', received: 1, total: 2 });
    expect(screen.getByRole('button', { name: 'Stop listening' })).toHaveAttribute(
      'data-state',
      'downloading',
    );
  });

  it('shows idle for a run of another session', () => {
    render({ phase: 'listening', levels: [], seconds: 0 }, 's2', 's1');
    const button = screen.getByRole('button', { name: 'Start listening' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(button).toHaveAttribute('data-state', 'idle');
  });

  it('keeps the focus where it was, so Enter still reaches the terminal', async () => {
    const { user } = render({ phase: 'idle' }, null);
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();
    await user.click(screen.getByRole('button', { name: 'Start listening' }));
    expect(field).toHaveFocus();
    field.remove();
  });
});

describe('SpeechControls', () => {
  it('puts the waveform left of the microphone button', () => {
    installBridge({ 'config.get': () => defaultConfig() });
    const controller: SpeechController = {
      view: { phase: 'listening', levels: [0.5], seconds: 1 },
      sessionId: 's1',
      talk: vi.fn(() => true),
      dismiss: vi.fn(),
    };
    renderWithQueries(
      <SpeechContext value={controller}>
        <SpeechControls sessionId="s1" />
      </SpeechContext>,
    );
    const meter = screen.getByRole('meter', { name: 'Microphone level' });
    const button = screen.getByRole('button', { name: 'Stop listening' });
    expect(meter.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows an error of its session without the microphone button when no agent runs', () => {
    installBridge({ 'config.get': () => defaultConfig() });
    const controller: SpeechController = {
      view: { phase: 'error', message: 'The text was not sent.' },
      sessionId: 's1',
      talk: vi.fn(() => true),
      dismiss: vi.fn(),
    };
    renderWithQueries(
      <SpeechContext value={controller}>
        <SpeechControls sessionId="s1" microphone={false} />
      </SpeechContext>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('The text was not sent.');
    expect(screen.queryByRole('button', { name: /listening/ })).not.toBeInTheDocument();
  });
});
