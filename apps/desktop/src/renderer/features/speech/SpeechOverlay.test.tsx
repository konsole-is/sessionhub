import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { MicButton } from './MicButton.tsx';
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

  it('shows the words so far while it listens', () => {
    render({ phase: 'listening', text: 'run the', level: 0.4 });
    expect(screen.getByRole('status')).toHaveTextContent('Listening');
    expect(screen.getByRole('status')).toHaveTextContent('run the');
    expect(screen.getByRole('meter', { name: 'Microphone level' })).toHaveAttribute(
      'aria-valuenow',
      '40',
    );
  });

  it('shows the words so far while it transcribes', () => {
    render({ phase: 'transcribing', text: 'run the tests' });
    expect(screen.getByRole('status')).toHaveTextContent('Transcribing');
    expect(screen.getByRole('status')).toHaveTextContent('run the tests');
  });

  it('shows an error with a Dismiss button', async () => {
    const { controller, user } = render({ phase: 'error', message: 'No microphone found.' });
    expect(screen.getByRole('alert')).toHaveTextContent('No microphone found.');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(controller.dismiss).toHaveBeenCalled();
  });

  it('shows nothing for a run of another session', () => {
    render({ phase: 'listening', text: 'hello', level: 0 }, 's2', 's1');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByText('hello')).not.toBeInTheDocument();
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
      'Start listening (Alt Space)',
    );
  });

  it('stops listening on a click while it listens', async () => {
    const { controller, user } = render({ phase: 'listening', text: '', level: 0 });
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
    render({ phase: 'listening', text: '', level: 0 }, 's2', 's1');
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
