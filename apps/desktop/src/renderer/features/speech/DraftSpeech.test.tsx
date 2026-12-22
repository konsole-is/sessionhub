import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { Composer } from '../../components/chat/Composer.tsx';
import { installBridge } from '../../test/bridge.ts';
import { prItem } from '../../test/git.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { Conversation } from '../git/Conversation.tsx';
import { openRecorder } from './recorder.ts';
import { SpeechContext, useSpeechController } from './useSpeech.tsx';

vi.mock('./recorder.ts', () => ({ openRecorder: vi.fn() }));

function setup(post: () => Promise<null> = async () => null) {
  const { speech, request } = installBridge({
    'config.get': () => defaultConfig(),
    'git.reply': post,
  });
  const close = vi.fn((done?: () => void) => done?.());
  vi.mocked(openRecorder).mockImplementation(async (_, level) => {
    level(0.6);
    return { close };
  });
  const send = vi.fn();
  function App({ show, collapsed = false }: { show: boolean; collapsed?: boolean }) {
    const controller = useSpeechController();
    return (
      <SpeechContext value={controller}>
        <div hidden={collapsed}>{show && <Composer placeholder="Private" onSend={send} />}</div>
        <Conversation
          item={prItem(1)}
          sessionId="s1"
          filter="all"
          onFilter={vi.fn()}
          threads={[]}
        />
      </SpeechContext>
    );
  }
  const { rerender } = renderWithQueries(<App show />);
  const user = userEvent.setup();
  const listen = async (index = 0) => {
    await user.click(screen.getAllByRole('button', { name: 'Start listening' })[index]!);
    await waitFor(() => expect(speech.speech.start).toHaveBeenCalled());
    await act(async () => speech.ready());
    await screen.findByRole('meter', { name: 'Microphone level' });
  };
  const stop = () => user.click(screen.getByRole('button', { name: 'Stop listening' }));
  const finish = () => act(() => speech.emit({ type: 'final', text: 'um, hello' }));
  return {
    listen,
    stop,
    finish,
    close,
    send,
    request,
    user,
    collapse: () => rerender(<App show collapsed />),
    hide: () => rerender(<App show={false} />),
  };
}

it('keeps speech and the waveform in the original draft and preserves edits without sending', async () => {
  const s = setup();
  const draft = screen.getByRole('textbox', { name: 'Private' }) as HTMLTextAreaElement;
  await s.user.click(screen.getByRole('button', { name: 'Comment on GitHub' }));
  await s.listen();
  expect(screen.getByRole('button', { name: 'Start listening' })).toBeDisabled();
  await s.stop();
  await s.user.type(draft, 'First last');
  draft.setSelectionRange(6, 6);
  const other = screen.getByRole('textbox', { name: 'Comment on GitHub' });
  await s.user.click(other);
  s.finish();
  expect(draft).toHaveValue('First hello last');
  expect(other).toHaveValue('');
  expect(s.send).not.toHaveBeenCalled();
  expect(s.request.mock.calls.some(([method]) => method.startsWith('terminals.'))).toBe(false);
  await s.user.click(draft);
  await s.user.keyboard('{Enter}');
  expect(s.send).toHaveBeenCalledWith('First hello last');
});

it('dictates a direct Git comment without posting', async () => {
  const s = setup();
  await s.user.click(screen.getByRole('button', { name: 'Comment on GitHub' }));
  await s.listen(1);
  await s.stop();
  s.finish();
  expect(screen.getByRole('textbox', { name: 'Comment on GitHub' })).toHaveValue('hello');
  expect(s.request.mock.calls.map(([method]) => method)).not.toContain('git.reply');
});

it('closes the microphone when its field disappears', async () => {
  const s = setup();
  await s.listen();
  s.hide();
  expect(s.close).toHaveBeenCalled();
});

it('discards a late result after the original field disappears', async () => {
  const s = setup();
  await s.listen();
  await s.stop();
  s.hide();
  await s.user.click(screen.getByRole('button', { name: 'Comment on GitHub' }));
  s.finish();
  expect(screen.getByRole('textbox')).toHaveValue('');
  expect(s.send).not.toHaveBeenCalled();
});

it('stops listening when a chat collapses with its draft still mounted', async () => {
  const s = setup();
  await s.listen();
  s.collapse();
  expect(s.close).toHaveBeenCalled();
});

it('keeps the draft unsent during dictation and lets Escape cancel the recording', async () => {
  const s = setup();
  const draft = screen.getByRole('textbox', { name: 'Private' });
  await s.user.type(draft, 'Keep this');
  await s.listen();
  await s.user.click(draft);
  await s.user.keyboard('{Enter}{Escape}');
  expect(s.send).not.toHaveBeenCalled();
  expect(s.close).toHaveBeenCalled();
  expect(draft).toHaveValue('Keep this');
});

it('blocks dictation only in the pending Git comment and restores it for later edits', async () => {
  let finish!: () => void;
  const pending = new Promise<null>((resolve) => {
    finish = () => resolve(null);
  });
  const s = setup(() => pending);
  await s.user.click(screen.getByRole('button', { name: 'Comment on GitHub' }));
  const draft = screen.getByRole('textbox', { name: 'Comment on GitHub' });
  const controls = within(draft.closest<HTMLElement>('[data-composer]')!);
  const mic = () => controls.getByRole('button', { name: 'Start listening' });
  await s.user.type(draft, 'First{Enter}');
  expect(mic()).toBeDisabled();
  expect(screen.getAllByRole('button', { name: 'Start listening' })[0]).toBeEnabled();
  await s.user.type(draft, ' next');
  await act(async () => {
    finish();
    await pending;
  });
  expect(mic()).toBeEnabled();
  await s.listen(1);
  await s.stop();
  s.finish();
  expect(draft).toHaveValue('First next hello');
});
