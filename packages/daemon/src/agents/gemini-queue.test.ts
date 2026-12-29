import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prRead } from '../../test/fake-code-host.ts';
import { memoryStore, reviewRecord, sessionRecord } from '../../test/helpers.ts';
import { GeminiQueue } from './gemini-queue.ts';
import type { GeminiDelivery } from './gemini-inbox.ts';

const sessionId = 'gemini-session';
const label = { from: 'sessionhub', purpose: 'review' } as const;

function setup({ transcript = true } = {}) {
  const store = memoryStore();
  const cwd = mkdtempSync(join(tmpdir(), 'queue-'));
  store.insertSession(
    sessionRecord({ id: sessionId, agent: 'gemini', agentSessionId: 'original', cwd }),
  );
  const status = {
    conversationId: 'original',
    transcriptPath: join(cwd, 'transcript.jsonl'),
    searchPath: '/bin',
  };
  if (transcript) writeFileSync(status.transcriptPath, '');
  let visible: typeof status | undefined = status;
  const send = vi.fn(async (_item: GeminiDelivery) => true);
  const open = (notify = () => {}) =>
    new GeminiQueue(store, () => visible, notify, process.env, send);
  const queue = open();
  return {
    store,
    queue,
    open,
    send,
    status,
    switchTo: (id: string) => {
      visible = { ...status, conversationId: id };
      queue.wake(sessionId);
    },
  };
}

describe('Gemini message queue', () => {
  it('accepts a follow-up queued as soon as the previous delivery resolves', async () => {
    const { queue, send } = setup();
    expect(await queue.enqueue(sessionId, 'one', { label })).toBe(true);
    const second = queue.enqueue(sessionId, 'two', { label });
    await queue.settle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(await second).toBe(true);
  });

  it('keeps a failed retry uncertain if the transcript cannot be checked', async () => {
    const { queue, send } = setup({ transcript: false });
    send.mockResolvedValueOnce(false);
    const delivery = queue.enqueue(sessionId, 'first', { label });
    await queue.settle();
    expect(() => queue.retry(sessionId, queue.pending(sessionId)!.id)).toThrow(/transcript/);
    await queue.stop();
    expect(await delivery).toBe(false);
    expect(send).toHaveBeenCalledOnce();
  });

  it('does not strand new comments behind a stale CI check after restart', async () => {
    const { queue, open, send } = setup();
    send.mockResolvedValueOnce(false);
    const first = queue.enqueue(sessionId, 'old head', { label, ready: () => true });
    await queue.settle();
    await queue.stop();
    expect(await first).toBe(false);
    const reopened = open();
    const comment = reopened.enqueue(sessionId, 'new comment', {
      label: { from: 'owner', purpose: 'comment' },
    });
    await reopened.settle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(await comment).toBe(true);
  });

  it('submits identical prompts in order, waiting for each acceptance', async () => {
    const { queue, send } = setup();
    const first = Promise.withResolvers<boolean>();
    send.mockImplementationOnce(() => first.promise);
    const pending = ['one', 'one', 'three'].map((text) =>
      queue.enqueue(sessionId, text, { label }),
    );
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(queue.pending(sessionId)?.count).toBe(3);
    first.resolve(true);
    expect(await Promise.all(pending)).toEqual([true, true, true]);
    const messages = send.mock.calls.map(([delivery]) => delivery);
    expect(messages.map((m) => m.text.split('\n')[0])).toEqual(['one', 'one', 'three']);
    expect(new Set(messages.map((m) => m.id)).size).toBe(3);
    expect(queue.pending(sessionId)).toBeUndefined();
  });

  it('pauses on a fork and rechecks the head before sending', async () => {
    const { queue, send, switchTo } = setup();
    switchTo('fork');
    let due = true;
    const pending = queue.enqueue(sessionId, 'old head', { label, ready: () => due });
    const next = queue.enqueue(sessionId, 'next', { label });
    await queue.settle();
    expect(send).not.toHaveBeenCalled();
    due = false;
    switchTo('original');
    expect(await pending).toBe(false);
    expect(await next).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].conversationId).toBe('original');
  });

  it('blocks later messages after an uncertain send and reconciles before retry', async () => {
    const { queue, send, status } = setup();
    send.mockResolvedValueOnce(false);
    const onSubmitted = vi.fn();
    const first = queue.enqueue(sessionId, 'one', { label, onSubmitted });
    const next = queue.enqueue(sessionId, 'two', { label });
    await queue.settle();
    const pending = queue.pending(sessionId)!;
    expect(pending.state).toBe('uncertain');
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    writeFileSync(
      status.transcriptPath,
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        status: 'DONE',
        content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
      }) + '\n',
    );
    queue.retry(sessionId, pending.id);
    expect(await first).toBe(true);
    expect(await next).toBe(true);
    expect(onSubmitted).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    { action: 'dispatch', question: 'answered', expected: ['Earlier message'] },
    { action: 'retry', question: 'answered', expected: [] },
    { action: 'dispatch', question: 'replaced', expected: ['Earlier message'] },
    { action: 'dispatch', question: 'unchanged', expected: ['Earlier message', 'main'] },
  ])(
    'checks the original question before choice $action ($question)',
    async ({ action, question, expected }) => {
      const { queue, store, send } = setup();
      send.mockResolvedValueOnce(false);
      const earlier =
        action === 'dispatch' ? queue.enqueue(sessionId, 'Earlier message', { label }) : undefined;
      await queue.settle();
      store.updateSession(sessionId, {
        state: 'needs_you',
        attentionKind: 'question',
        attention: 'Which branch?',
        attentionOptions: ['main', 'release'],
      });
      queue.newQuestion(sessionId);
      const choice = queue.enqueue(sessionId, 'main', {
        label: { from: 'owner', purpose: 'answer' },
        questionId: queue.questionId(sessionId),
        ready: () => true,
      });
      await queue.settle();
      if (question === 'answered')
        store.updateSession(sessionId, { state: 'working', attention: null });
      if (question === 'replaced') queue.newQuestion(sessionId);
      send.mockClear();
      queue.retry(sessionId, queue.pending(sessionId)!.id);
      await queue.settle();
      if (action === 'dispatch') expect(await earlier).toBe(true);
      expect(await choice).toBe(question === 'unchanged');
      const prompts = send.mock.calls.map(([delivery]) => delivery.text.split('\n')[0]);
      expect(prompts).toEqual(expected);
      expect(queue.pending(sessionId)).toBeUndefined();
      if (question === 'replaced')
        expect(store.getSession(sessionId)?.attention).toBe('Which branch?');
    },
  );

  it('does not silently retry after restarting the daemon', async () => {
    const { queue, send, open } = setup();
    send.mockResolvedValueOnce(false);
    const sent = queue.enqueue(sessionId, 'one', { label });
    await queue.settle();
    await queue.stop();
    expect(await sent).toBe(false);
    const changed = vi.fn();
    const reopened = open(changed);
    reopened.wake(sessionId);
    await reopened.settle();
    expect(send).toHaveBeenCalledTimes(1);
    const pending = reopened.pending(sessionId)!;
    expect(pending.state).toBe('uncertain');
    writeFileSync(send.mock.calls[0]![0].transcriptPath, '{}\n');
    changed.mockClear();
    reopened.retry(sessionId, pending.id);
    expect(changed).toHaveBeenCalledOnce();
    expect(reopened.pending(sessionId)?.state).toBe('sending');
    await reopened.settle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(reopened.pending(sessionId)).toBeUndefined();
  });

  it('does not replay a guarded message without its original checks after restart', async () => {
    const { queue, send, open } = setup();
    send.mockResolvedValueOnce(false);
    const sent = queue.enqueue(sessionId, 'old CI', { label, ready: () => true });
    await queue.settle();
    await queue.stop();
    expect(await sent).toBe(false);
    const reopened = open();
    const old = reopened.pending(sessionId)!;
    expect(() => reopened.retry(sessionId, old.id)).toThrow();
    const current = reopened.enqueue(sessionId, 'new CI', { label, ready: () => true });
    expect(await current).toBe(true);
    expect(send.mock.calls.map(([d]) => d.text.split('\n')[0])).toEqual(['old CI', 'new CI']);
  });
});

it('reconciles an accepted message at stop and pauses the rest of that session only', async () => {
  const { send, store, status } = setup();
  const other = 'other';
  store.insertSession(sessionRecord({ id: other, agent: 'gemini', agentSessionId: 'second' }));
  const queue = new GeminiQueue(
    store,
    (id) =>
      id === sessionId
        ? status
        : { ...status, conversationId: 'second', transcriptPath: status.transcriptPath + '.other' },
    vi.fn(),
    process.env,
    send,
  );
  const first = Promise.withResolvers<boolean>();
  const second = Promise.withResolvers<boolean>();
  send.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const onSubmitted = vi.fn();
  const batch = queue.enqueue(sessionId, ['one', 'two'], { label, onSubmitted });
  const unrelated = queue.enqueue(other, 'separate', { label });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  queue.wake(sessionId);

  const stopping = queue.stopSession(sessionId);
  expect(send.mock.calls[0]![0].signal?.aborted).toBe(true);
  expect(send.mock.calls[1]![0].signal?.aborted).toBe(false);
  first.resolve(true);
  await stopping;
  expect(onSubmitted).toHaveBeenCalledOnce();
  expect(queue.pending(sessionId)?.state).toBe('waiting');
  expect(send).toHaveBeenCalledTimes(2);

  second.resolve(true);
  expect(await unrelated).toBe(true);
  queue.wake(sessionId);
  expect(await batch).toBe(true);
  expect(send.mock.calls[2]![0].text.split('\n')[0]).toBe('two');
  expect(send.mock.calls[2]![0].signal?.aborted).toBe(false);
});

it('releases callers after a confirmed stop and keeps the interrupted delivery for retry', async () => {
  const { queue, send, status } = setup();
  const started = Promise.withResolvers<void>();
  send.mockImplementationOnce(
    ({ signal }) =>
      new Promise<boolean>((resolve) => {
        signal!.addEventListener('abort', () => resolve(false), { once: true });
        started.resolve();
      }),
  );
  const onSubmitted = vi.fn();
  const onInboxRejected = vi.fn();
  const delivery = queue.enqueue(sessionId, 'in flight', { label, onSubmitted, onInboxRejected });
  const waiting = queue.enqueue(sessionId, 'later', { label });
  await started.promise;
  const id = queue.pending(sessionId)!.id;
  await queue.stopSession(sessionId);
  expect(queue.pending(sessionId)).toMatchObject({ id, state: 'uncertain', count: 2 });
  queue.finishSession(sessionId);
  expect(await Promise.all([delivery, waiting])).toEqual([false, false]);
  expect(onSubmitted).not.toHaveBeenCalled();
  expect(onInboxRejected).not.toHaveBeenCalled();
  expect(queue.pending(sessionId)).toMatchObject({ id, state: 'uncertain', count: 2 });
  queue.wake(sessionId);
  await queue.settle();
  expect(send).toHaveBeenCalledOnce();

  writeFileSync(status.transcriptPath, '{}\n');
  queue.retry(sessionId, id);
  await queue.settle();
  expect(send.mock.calls[1]![0].id).toBe(id);
  expect(queue.pending(sessionId)).toBeUndefined();
  expect(onSubmitted).not.toHaveBeenCalled();
});

it('cancels a queued message before it can reach a reconnected conversation', async () => {
  const { queue, switchTo, send } = setup();
  switchTo('fork');
  const controller = new AbortController();
  const beforeSubmit = vi.fn();
  const pending = queue.enqueue(sessionId, 'expired', {
    label,
    beforeSubmit,
    signal: controller.signal,
  });
  await queue.settle();
  controller.abort();
  switchTo('original');
  await queue.settle();
  expect(send).not.toHaveBeenCalled();
  expect(beforeSubmit).not.toHaveBeenCalled();
  expect(await pending).toBe(false);
  expect(queue.pending(sessionId)).toBeUndefined();
});

it('keeps the original reservation while a submission is unconfirmed', async () => {
  const { queue, send, status } = setup();
  const beforeSubmit = vi.fn();
  const onInboxRejected = vi.fn();
  const onSubmitted = vi.fn();
  send.mockImplementationOnce(async () => {
    expect(beforeSubmit).toHaveBeenCalledOnce();
    return false;
  });
  const pending = queue.enqueue(sessionId, 'fix', {
    label,
    beforeSubmit,
    onInboxRejected,
    onSubmitted,
  });
  await queue.settle();
  expect(beforeSubmit).toHaveBeenCalledOnce();
  expect(onInboxRejected).not.toHaveBeenCalled();
  expect(onSubmitted).not.toHaveBeenCalled();
  writeFileSync(status.transcriptPath, '{}\n');
  queue.retry(sessionId, queue.pending(sessionId)!.id);
  expect(await pending).toBe(true);
  expect(beforeSubmit).toHaveBeenCalledOnce();
  expect(onSubmitted).toHaveBeenCalledOnce();
});

it('checks each batch part and discards the rest after a refusal', async () => {
  const { queue, send } = setup();
  const beforeSubmit = vi.fn();
  const onSubmitted = vi.fn();
  const pending = queue.enqueue(sessionId, ['first', 'stale', 'last'], {
    label,
    beforeSubmit,
    onSubmitted,
    ready: () => onSubmitted.mock.calls.length === 0,
  });
  expect(await pending).toBe(false);
  expect(beforeSubmit).toHaveBeenCalledOnce();
  expect(onSubmitted).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  expect(queue.pending(sessionId)).toBeUndefined();
});

it('releases the queue if a reservation fails before the sender starts', async () => {
  const { queue, send } = setup();
  const first = queue.enqueue(sessionId, 'old', {
    label,
    beforeSubmit: () => {
      throw new Error('conflicting reservation');
    },
  });
  const next = queue.enqueue(sessionId, 'new', { label });
  await queue.settle();
  expect(queue.pending(sessionId)).toBeUndefined();
  expect(await first).toBe(false);
  expect(await next).toBe(true);
  expect(send.mock.calls.map(([delivery]) => delivery.text.split('\n')[0])).toEqual(['new']);
});

it('does not reattach an identical private request to an old reservation', async () => {
  const { queue, send, open } = setup();
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'same', { label, beforeSubmit: vi.fn() });
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  const restarted = open();
  const beforeSubmit = vi.fn();
  const current = restarted.enqueue(sessionId, 'same', { label, beforeSubmit });
  await restarted.settle();
  expect(beforeSubmit).toHaveBeenCalledOnce();
  expect(await current).toBe(true);
  expect(send.mock.calls[0]![0].id).not.toBe(send.mock.calls[1]![0].id);
});

it('reconciles an accepted CI result after its producer supplies fresh checks', async () => {
  const { queue, send, status, open } = setup();
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'same CI', { label, ready: () => true });
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  writeFileSync(
    status.transcriptPath,
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
    }) + '\n',
  );
  const restarted = open();
  restarted.wake(sessionId);
  await restarted.settle();
  const onSubmitted = vi.fn();
  expect(
    await restarted.enqueue(sessionId, 'same CI', { label, ready: () => true, onSubmitted }),
  ).toBe(true);
  expect(onSubmitted).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
});

it('reconciles an accepted result by check identity when its log text changes', async () => {
  const { queue, send, status, open } = setup();
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'no logs', {
    label,
    ready: () => true,
    ciResult: { key: 'check1', version: 'one', foundAt: 1 },
  });
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  writeFileSync(
    status.transcriptPath,
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
    }) + '\n',
  );
  const restarted = open();
  const onSubmitted = vi.fn();
  expect(
    await restarted.enqueue(sessionId, 'logs now available', {
      label,
      ready: () => true,
      ciResult: { key: 'check1', version: 'one', foundAt: 1 },
      onSubmitted,
    }),
  ).toBe(true);
  expect(onSubmitted).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
});

it('checks older transcript entries before resending an uncertain message', async () => {
  const { queue, send, status } = setup({ transcript: false });
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'test', { label });
  await queue.settle();
  writeFileSync(
    status.transcriptPath,
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
    }) +
      '\n' +
      '{}\n'.repeat(5400000),
  );
  queue.retry(sessionId, queue.pending(sessionId)!.id);
  expect(await old).toBe(true);
  expect(send).toHaveBeenCalledOnce();
});

it('reports expiry instead of silently consuming an expired retry', async () => {
  const { queue, send, status } = setup();
  send.mockResolvedValueOnce(false);
  const controller = new AbortController();
  const old = queue.enqueue(sessionId, 'test', { label, signal: controller.signal });
  await queue.settle();
  writeFileSync(status.transcriptPath, '{}\n');
  controller.abort();
  expect(() => queue.retry(sessionId, queue.pending(sessionId)!.id)).toThrow(/expired/i);
  await queue.settle();
  expect(await old).toBe(false);
  expect(send).toHaveBeenCalledOnce();
  expect(queue.pending(sessionId)).toBeUndefined();
});

it('retries a local comment after restart when the review head is unchanged', async () => {
  const { queue, send, status, store } = setup();
  store.insertReview(reviewRecord({ sessionId }));
  const id = store.createThread({ sessionId, root: '/r', path: 'x', fromLine: 1, toLine: 1 });
  const pending = { local: 'test', at: 10 };
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'test', {
    label,
    commentId: id,
    localComment: pending.local,
    beforeSubmit: () => store.setPendingComment(id, pending),
  });
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  const confirm = vi.fn();
  const changed = vi.fn();
  const restarted = new GeminiQueue(store, () => status, changed, process.env, send, confirm);
  writeFileSync(status.transcriptPath, '{}\n');
  expect(restarted.pending(sessionId)?.state).toBe('uncertain');
  restarted.retry(sessionId, restarted.pending(sessionId)!.id);
  await restarted.settle();
  expect(confirm).toHaveBeenCalledWith(id, pending);
  expect(changed).toHaveBeenCalledWith(sessionId, true);
  expect(send.mock.calls[1]![0].id).toBe(send.mock.calls[0]![0].id);
  expect(restarted.pending(sessionId)).toBeUndefined();
});

it.each([false, true])(
  'rejects a line comment after the review moves to a new head (restart %s)',
  async (restart) => {
    const { queue, store, send, status, open } = setup();
    store.insertReview(reviewRecord({ sessionId }));
    const id = store.createThread({ sessionId, root: '/r', path: 'a', fromLine: 3, toLine: 3 });
    const body = 'Check this line.';
    const rejected = vi.fn(() => store.setPendingComment(id, null));
    send.mockResolvedValueOnce(false);
    const delivery = queue.enqueue(sessionId, 'a:3 ' + body, {
      label,
      commentId: id,
      localComment: body,
      beforeSubmit: () => store.setPendingComment(id, store.localComment(id, body)),
      onInboxRejected: rejected,
    });
    await queue.settle();
    if (restart) await queue.stop();
    store.updateReview(sessionId, { head: 'c'.repeat(40) });
    writeFileSync(status.transcriptPath, '{}\n');
    const active = restart ? open() : queue;
    active.retry(sessionId, active.pending(sessionId)!.id);
    await active.settle();
    expect(send).toHaveBeenCalledOnce();
    expect(await delivery).toBe(false);
    expect(rejected).toHaveBeenCalledTimes(restart ? 0 : 1);
    expect(active.pending(sessionId)).toBeUndefined();
    expect(store.pendingComment(id)).toBeNull();
    expect(store.getThread(id)?.messages).toMatchObject([{ authorName: 'You (not sent)', body }]);
    expect(store.requestsAwaitingAgent(sessionId)).toEqual([]);
  },
);

it('confirms an accepted line comment before checking the new review head', async () => {
  const { queue, store, send, status } = setup();
  store.insertReview(reviewRecord({ sessionId }));
  const id = store.createThread({ sessionId, root: '/r', path: 'a', fromLine: 3, toLine: 3 });
  const pending = { local: 'Check this line.', at: 10 };
  send.mockResolvedValueOnce(false);
  void queue.enqueue(sessionId, 'a:3 ' + pending.local, {
    label,
    commentId: id,
    localComment: pending.local,
    beforeSubmit: () => store.setPendingComment(id, pending),
  });
  await queue.settle();
  await queue.stop();
  store.updateReview(sessionId, { head: 'c'.repeat(40) });
  writeFileSync(
    status.transcriptPath,
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
    }) + '\n',
  );
  const confirm = vi.fn();
  const restored = new GeminiQueue(store, () => status, vi.fn(), process.env, send, confirm);
  restored.retry(sessionId, restored.pending(sessionId)!.id);
  await restored.settle();
  expect(confirm).toHaveBeenCalledExactlyOnceWith(id, pending);
  expect(send).toHaveBeenCalledOnce();
  expect(restored.pending(sessionId)).toBeUndefined();
});

it.each([false, true])(
  'only checks for a receipt if the original transcript was missing (restart %s)',
  async (restart) => {
    const { queue, send, status, open, store } = setup({ transcript: false });
    send.mockResolvedValueOnce(false);
    const delivery = queue.enqueue(sessionId, 'one', { label });
    await queue.settle();
    const [{ id, text }] = send.mock.calls[0]!;
    const receipt = JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
    });
    const file = status.transcriptPath;
    writeFileSync(file, receipt + '\n');
    renameSync(file, file + '.old');
    writeFileSync(file, '{}\n');
    if (restart) await queue.stop();
    const active = restart ? open() : queue;
    active.retry(sessionId, id);
    await active.settle();
    expect(send).toHaveBeenCalledOnce();
    expect(active.pending(sessionId)).toMatchObject({ id, state: 'uncertain' });
    expect(store.activityOf([sessionId])).toContainEqual(
      expect.objectContaining({
        tone: 'attention',
        text: expect.stringContaining('did not resend'),
      }),
    );

    writeFileSync(file, receipt + '\n');
    active.retry(sessionId, id);
    await active.settle();
    expect(send).toHaveBeenCalledOnce();
    expect(active.pending(sessionId)).toBeUndefined();
    expect(await delivery).toBe(!restart);
  },
);

it('refuses to retry when rotation removed the original transcript', async () => {
  const { queue, send, status } = setup();
  writeFileSync(status.transcriptPath, '{}\n');
  send.mockResolvedValueOnce(false);
  const delivery = queue.enqueue(sessionId, 'one', { label });
  await queue.settle();
  renameSync(status.transcriptPath, status.transcriptPath + '.old');
  writeFileSync(status.transcriptPath, '{}\n');
  expect(() => queue.retry(sessionId, queue.pending(sessionId)!.id)).toThrow(/transcript/);
  await queue.stop();
  expect(await delivery).toBe(false);
  expect(send).toHaveBeenCalledOnce();
});

it.each([true, false])(
  'checks private discussion closure on retry (restart %s)',
  async (restart) => {
    const { queue, send, open, store, status } = setup();
    const threadId = store.createThread({
      sessionId,
      root: '/r',
      path: 'x',
      fromLine: 1,
      toLine: 1,
    });
    const id = store.addMessage({
      threadId,
      author: 'you',
      authorName: 'You',
      body: 'private',
      privateReplyPending: true,
    });
    store.openDiscussion('repo', 'host', 5);
    send.mockResolvedValueOnce(false);
    const old = queue.enqueue(sessionId, 'private', {
      label,
      commentId: -id,
      discussion: { key: 'repo', ref: 'host' },
      beforeSubmit: () => {},
    });
    await queue.settle();
    if (restart) await queue.stop();
    store.closeDiscussion('repo', 'host');
    store.openDiscussion('repo', 'host', 7);
    const later = store.addMessage({
      threadId,
      author: 'you',
      authorName: 'You',
      body: 'another question',
      privateReplyPending: true,
    });
    writeFileSync(status.transcriptPath, '{}\n');
    const restarted = restart ? open() : queue;
    restarted.retry(sessionId, restarted.pending(sessionId)!.id);
    await restarted.settle();
    expect(send).toHaveBeenCalledOnce();
    expect(await old).toBe(false);
    expect(store.getMessage(id)).toMatchObject({ body: 'private', privateReplyPending: false });
    expect(store.getMessage(later)?.privateReplyPending).toBe(true);
  },
);

it.each(['disappears', 'rotates'])(
  'keeps a retry unconfirmed when the transcript %s before scanning',
  async (change) => {
    const { queue, send, status } = setup();
    send.mockResolvedValueOnce(false);
    const old = queue.enqueue(sessionId, 'one', { label });
    await queue.settle();
    writeFileSync(status.transcriptPath, '{}\n');
    queue.retry(sessionId, queue.pending(sessionId)!.id);
    if (change === 'disappears') unlinkSync(status.transcriptPath);
    else {
      renameSync(status.transcriptPath, status.transcriptPath + '.old');
      writeFileSync(status.transcriptPath, '{}\n');
    }
    await queue.settle();
    expect(send).toHaveBeenCalledOnce();
    expect(queue.pending(sessionId)?.state).toBe('uncertain');
    await queue.stop();
    expect(await old).toBe(false);
  },
);

it('confirms the reserved auto-fix entries on restart without replaying the rest of the batch', async () => {
  const { queue, send, status, store } = setup();
  const id = store.createThread({ sessionId, root: '/r', path: 'x', fromLine: 1, toLine: 1 });
  const pending = {
    key: 'repo',
    ref: 'ref',
    askedAt: null,
    body: 'Auto-fix',
    auto: { id: 'ref', attempt: 5, at: 1, quote: { author: 'dev', text: 'change', at: 1 } },
  };
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, ['test', 'more'], {
    label,
    autoFixRequests: () => [{ id, pending }],
    beforeSubmit: () => store.setPendingComment(id, pending),
  });
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  writeFileSync(
    status.transcriptPath,
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
    }) + '\n',
  );
  const confirm = vi.fn();
  const changed = vi.fn();
  const restarted = new GeminiQueue(store, () => status, changed, process.env, send, confirm);
  restarted.wake(sessionId);
  await restarted.settle();
  expect(confirm).toHaveBeenCalledWith(id, pending);
  expect(changed).toHaveBeenCalledWith(sessionId, true);
  expect(send).toHaveBeenCalledOnce();
  expect(restarted.pending(sessionId)).toBeUndefined();
});

it('keeps auto-fix available for another retry when Gemini is busy', async () => {
  const { store, send, status } = setup();
  const id = store.createThread({ sessionId, root: '/r', path: 'x', fromLine: 1, toLine: 1 });
  const pending = {
    key: 'repo',
    ref: 'ref',
    askedAt: null,
    body: 'Fix',
    auto: { id: 'ref', at: 1, attempt: 5, quote: { author: 'dev', text: 'change', at: 1 } },
  };
  let idle = true;
  const queue = new GeminiQueue(
    store,
    () => status,
    vi.fn(),
    process.env,
    send,
    vi.fn(),
    () => (idle ? true : 'wait'),
  );
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'Fix', {
    label,
    ready: () => idle,
    autoFixRequests: () => [{ id, pending }],
    beforeSubmit: () => store.setPendingComment(id, pending),
  });
  await queue.settle();
  const attempt = queue.pending(sessionId)!.id;
  writeFileSync(status.transcriptPath, '{}\n');
  idle = false;
  queue.retry(sessionId, attempt);
  await queue.settle();
  expect(queue.pending(sessionId)?.id).toBe(attempt);
  expect(send).toHaveBeenCalledOnce();
  const answer = queue.enqueue(sessionId, 'Yes', {
    label: { from: 'owner', purpose: 'answer' },
    ready: () => true,
  });
  await queue.settle();
  expect(send.mock.calls[1]?.[0].text).toContain('Yes');
  expect(await answer).toBe(true);
  idle = true;
  queue.retry(sessionId, attempt);
  await queue.settle();
  expect(await old).toBe(true);
  expect(send.mock.calls[2]![0].id).toBe(attempt);
});

it('does not retry a conflict fix after a clean poll on the same head and a restart', async () => {
  const { queue, store, send, open, status } = setup();
  const id = store.createThread({ sessionId, root: '/r', path: 'x', fromLine: 1, toLine: 1 });
  const pending = { key: 'repo', ref: 'conflict', askedAt: null, body: 'Fix' };
  const refresh = (clean: boolean) =>
    store.saveHostItem('repo', {
      kind: 'pr',
      title: 'PR',
      fetchedAt: 1,
      final: false,
      detail: prRead(clean ? { mergeable: 'MERGEABLE' as 'CONFLICTING' } : {}).detail,
    });
  refresh(false);
  send.mockResolvedValueOnce(false);
  store.openDiscussion('repo', 'conflict', 5);
  const old = queue.enqueue(sessionId, 'Fix', {
    label,
    commentId: id,
    discussion: { key: 'repo', ref: 'conflict' },
    beforeSubmit: () => store.setPendingComment(id, pending),
  });
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  refresh(true);
  writeFileSync(status.transcriptPath, '{}\n');
  const restarted = open();
  restarted.retry(sessionId, restarted.pending(sessionId)!.id);
  await restarted.settle();
  expect(send).toHaveBeenCalledOnce();
});

it('preserves the attempt for a PR that refreshes after a different PR', async () => {
  const { queue, store, send, open, status } = setup();
  store.recordCiResult('first', 'one', 'passed', 'due', 1);
  store.recordCiResult('second', 'two', 'passed', 'due', 2);
  const first = {
    label,
    ready: () => true,
    ciResult: { key: 'first', version: 'one', foundAt: 1 },
  };
  const second = {
    label,
    ready: () => true,
    ciResult: { key: 'second', version: 'two', foundAt: 2 },
  };
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'second', second);
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  writeFileSync(
    status.transcriptPath,
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
    }) + '\n',
  );
  const restarted = open();
  expect(await restarted.enqueue(sessionId, 'first', first)).toBe(true);
  expect(await restarted.enqueue(sessionId, 'second', second)).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
});

it('keeps identical owner answers distinct across restarts', async () => {
  const { queue, send, status, open } = setup();
  const options = { label: { from: 'owner', purpose: 'answer' } as const, ready: () => true };
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'Yes', options);
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  writeFileSync(
    status.transcriptPath,
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
    }) + '\n',
  );
  const restarted = open();
  expect(await restarted.enqueue(sessionId, 'Yes', options)).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![0].id).not.toBe(send.mock.calls[0]![0].id);
});

it.each([true, false])(
  'recovers a queued private comment before another owner message (closed %s)',
  async (closed) => {
    const { queue, send, open, store, switchTo } = setup();
    const threadId = store.createThread({
      sessionId,
      root: '/r',
      path: 'x',
      fromLine: 1,
      toLine: 1,
    });
    const id = store.addMessage({
      threadId,
      author: 'you',
      authorName: 'You',
      body: 'private',
      privateReplyPending: true,
    });
    switchTo('fork');
    const owner = { from: 'owner', purpose: 'comment' } as const;
    const old = queue.enqueue(sessionId, 'private', {
      label: owner,
      commentId: -id,
      discussion: { key: 'repo', ref: 'host' },
      beforeSubmit: () => store.openDiscussion('repo', 'host', 5),
    });
    await queue.stop();
    expect(await old).toBe(false);
    expect(store.discussionWaits().get('repo')?.get('host')).toBeUndefined();
    if (closed) store.closeDiscussion('repo', 'host');
    switchTo('original');
    const restarted = open();
    const next = restarted.enqueue(sessionId, 'follow-up', {
      label: owner,
      beforeSubmit: () => {},
    });
    await restarted.settle();
    expect(await next).toBe(true);
    expect(send.mock.calls.map(([delivery]) => delivery.text.split('\n')[0])).toEqual(
      closed ? ['follow-up'] : ['private', 'follow-up'],
    );
    if (closed) expect(store.getMessage(id)).toBeNull();
    expect(store.discussionWaits().get('repo')?.get('host')).toEqual(
      closed ? undefined : { sessionId, stopped: false },
    );
    expect(restarted.pending(sessionId)).toBeUndefined();
  },
);

it.each(['session', 'owner', 'sessionhub'] as const)(
  'rechecks an interrupted %s handoff after restart',
  async (from) => {
    for (const result of ['accepted', 'uncertain', 'waiting']) {
      const { queue, send, status, open, switchTo } = setup();
      if (result === 'waiting') switchTo('fork');
      send.mockResolvedValueOnce(false);
      const old = queue.enqueue(sessionId, 'from parent', {
        label: {
          from,
          purpose:
            from === 'sessionhub'
              ? 'the end of a pull request'
              : from === 'owner'
                ? 'answer'
                : 'a message between sessions',
        },
        expireOnRestart: from === 'sessionhub',
        ...(from === 'session' && { signal: new AbortController().signal, beforeSubmit: vi.fn() }),
        ready: () => true,
      });
      await queue.settle();
      await queue.stop();
      expect(await old).toBe(false);
      switchTo('original');
      writeFileSync(
        status.transcriptPath,
        result === 'accepted'
          ? JSON.stringify({
              type: 'USER_INPUT',
              source: 'USER_EXPLICIT',
              status: 'DONE',
              content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
            })
          : '{}\n',
      );
      const restarted = open();
      restarted.wake(sessionId);
      await restarted.settle();
      if (result === 'uncertain') {
        const pending = restarted.pending(sessionId)!;
        expect(pending.state).toBe('uncertain');
        expect(() => restarted.retry(sessionId, pending.id)).toThrow(/expired/i);
        await restarted.settle();
      }
      expect(restarted.pending(sessionId)).toBeUndefined();
      expect(send).toHaveBeenCalledTimes(result === 'waiting' ? 0 : 1);
    }
  },
);

it.each([false, true])(
  'releases only the provisional discussion after restart and a head change (existing %s)',
  async (existing) => {
    const { queue, send, open, store, switchTo } = setup();
    const threadId = store.createThread({
      sessionId,
      root: '/r',
      path: 'x',
      fromLine: 1,
      toLine: 1,
    });
    if (existing) store.openDiscussion('repo', 'host', 2);
    switchTo('fork');
    for (const body of ['one', 'two']) {
      const id = store.addMessage({
        threadId,
        author: 'you',
        authorName: 'You',
        body,
        privateReplyPending: true,
      });
      void queue.enqueue(sessionId, body, {
        label,
        commentId: -id,
        discussion: { key: 'repo', ref: 'host' },
        beforeSubmit: () => store.openDiscussion('repo', 'host', 5),
      });
    }
    await queue.stop();
    store.saveHostItem('repo', {
      kind: 'pr',
      title: 'PR',
      fetchedAt: 1,
      final: false,
      detail: prRead().detail,
    });
    switchTo('original');
    const restarted = open();
    restarted.wake(sessionId);
    await restarted.settle();
    expect(send).not.toHaveBeenCalled();
    expect(store.getThread(threadId)?.messages).toEqual([]);
    expect(store.hasDiscussion('repo', 'host')).toBe(existing);
  },
);

it('waits for the first host read before retrying a restored manual conflict', async () => {
  const { queue, send, store, status } = setup();
  const id = store.createThread({ sessionId, root: '/r', path: 'x', fromLine: 1, toLine: 1 });
  const refresh = (clean: boolean) =>
    store.saveHostItem('repo', {
      kind: 'pr',
      title: 'PR',
      fetchedAt: 1,
      final: false,
      detail: prRead(clean ? { mergeable: 'MERGEABLE' as 'CONFLICTING' } : {}).detail,
    });
  refresh(false);
  store.openDiscussion('repo', 'conflict', 5);
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'Resolve and push.', {
    label,
    commentId: id,
    discussion: { key: 'repo', ref: 'conflict' },
    beforeSubmit: () =>
      store.setPendingComment(id, { key: 'repo', ref: 'conflict', askedAt: null, body: 'Fix' }),
  });
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  writeFileSync(status.transcriptPath, '{}\n');
  let fresh = false;
  const restarted = new GeminiQueue(
    store,
    () => status,
    vi.fn(),
    process.env,
    send,
    undefined,
    undefined,
    (key) => key === 'repo' && fresh,
  );
  const retry = () => restarted.retry(sessionId, restarted.pending(sessionId)!.id);
  expect(retry).toThrow(/refresh/i);
  await restarted.settle();
  expect(send).toHaveBeenCalledOnce();
  refresh(true);
  fresh = true;
  retry();
  await restarted.settle();
  expect(send).toHaveBeenCalledOnce();
  expect(restarted.pending(sessionId)).toBeUndefined();
});

it.each([true, false])(
  'releases the matching reservations after a stale batch retry (restart %s)',
  async (restart) => {
    const { send, store, status } = setup();
    const ids = ['a', 'b'].map((path) =>
      store.createThread({ sessionId, root: '/r', path, fromLine: 1, toLine: 1 }),
    );
    const open = () =>
      new GeminiQueue(
        store,
        () => status,
        vi.fn(),
        process.env,
        send,
        vi.fn(),
        () => false,
      );
    const queue = open();
    send.mockResolvedValueOnce(false);
    const release = vi.fn(() => {
      for (const id of ids) {
        store.finishHostSend('repo', String(id), 5, false);
        store.setPendingComment(id, null);
      }
    });
    const old = queue.enqueue(sessionId, 'A and B', {
      label,
      autoFixRequests: () => ids.map((id) => ({ id, pending: store.pendingComment(id)! })),
      beforeSubmit: () => {
        for (const id of ids) {
          store.reserveHostSend('repo', String(id), 5);
          store.setPendingComment(id, {
            key: 'repo',
            ref: String(id),
            askedAt: null,
            body: 'Fix',
            auto: {
              id: String(id),
              at: 1,
              attempt: 5,
              quote: { author: 'dev', text: 'revise', at: 1 },
            },
          });
        }
      },
      onInboxRejected: release,
    });
    await queue.settle();
    expect(store.hostSends(true).get('repo')?.size).toBe(2);
    if (restart) await queue.stop();
    const current = restart ? open() : queue;
    writeFileSync(status.transcriptPath, '{}\n');
    current.retry(sessionId, current.pending(sessionId)!.id);
    await current.settle();
    expect(send).toHaveBeenCalledOnce();
    expect(await old).toBe(false);
    expect(store.hostSends(true).get('repo')).toBeUndefined();
    expect(ids.map((id) => store.pendingComment(id))).toEqual([null, null]);
    expect(release).toHaveBeenCalledTimes(restart ? 0 : 1);
  },
);

it('refuses messages that cannot fit in a launch argument before staging the batch', async () => {
  const { queue, send } = setup();
  const beforeSubmit = vi.fn();
  const rejected = queue.enqueue(sessionId, ['ok', 'é'.repeat(75 * 1024)], { label, beforeSubmit });
  await queue.settle();
  expect(beforeSubmit).not.toHaveBeenCalled();
  expect(rejected).toBeNull();
  expect(queue.enqueue(sessionId, 'bad\0input', { label })).toBeNull();
  expect(await queue.enqueue(sessionId, 'normal', { label })).toBe(true);
  expect(send).toHaveBeenCalledOnce();
  expect(queue.pending(sessionId)).toBeUndefined();
});

it('delivers an answer while a private request awaits its first host read', async () => {
  const { queue, store, send, status, switchTo } = setup();
  const threadId = store.createThread({ sessionId, root: '/r', path: 'x', fromLine: 1, toLine: 1 });
  const id = store.addMessage({
    threadId,
    author: 'you',
    authorName: 'You',
    body: 'private',
    privateReplyPending: true,
  });
  switchTo('fork');
  const sent = queue.enqueue(sessionId, 'private', {
    label: { from: 'owner', purpose: 'comment' },
    commentId: -id,
    discussion: { key: 'repo', ref: 'x' },
    beforeSubmit: () => store.openDiscussion('repo', 'x', 1),
  });
  await queue.stop();
  expect(await sent).toBe(false);
  let fresh = false;
  const restarted = new GeminiQueue(
    store,
    () => status,
    vi.fn(),
    process.env,
    send,
    undefined,
    undefined,
    () => fresh,
  );
  const answer = restarted.enqueue(sessionId, 'answer', {
    label: { from: 'owner', purpose: 'answer' },
    ready: () => true,
  });
  await restarted.settle();
  expect(send).toHaveBeenCalledOnce();
  expect(await answer).toBe(true);
  expect(restarted.pending(sessionId)?.state).toBe('checking');
  fresh = true;
  restarted.wake(sessionId);
  await restarted.settle();
  expect(send.mock.calls.map(([delivery]) => delivery.text.split('\n')[0])).toEqual([
    'answer',
    'private',
  ]);
});

it('retires a dropped CI result when the pull request merged during restart', async () => {
  const { queue, open, store, send, status } = setup();
  store.recordCiResult('repo', 'one', 'passed', 'due', 1);
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'CI result', {
    label,
    ready: () => true,
    ciResult: { key: 'repo', version: 'one', foundAt: 1 },
  });
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  writeFileSync(
    status.transcriptPath,
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
    }),
  );
  const restarted = open();
  store.setCiResultStatus('repo', 'dropped');
  restarted.wake(sessionId);
  await restarted.settle();
  expect(restarted.pending(sessionId)).toBeUndefined();
  expect(store.ciResult('repo')?.status).toBe('dropped');
  expect(send).toHaveBeenCalledOnce();
});

it.each(['feedback', 'plan change'])(
  'releases unsubmitted automatic %s after restart for a fresh scan',
  async (kind) => {
    const { queue, send, open, switchTo } = setup();
    switchTo('fork');
    const pending = queue.enqueue(sessionId, 'old feedback', {
      label,
      ready: () => true,
      ...(kind === 'feedback'
        ? { autoFixRequests: () => [] }
        : { projectNote: () => ({ projectId: 'p' }) }),
    });
    await queue.settle();
    await queue.stop();
    expect(await pending).toBe(false);
    switchTo('original');
    const restored = open();
    restored.wake(sessionId);
    await restored.settle();
    expect(restored.pending(sessionId)).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  },
);

it.each(['crash', 'shutdown'])(
  'keeps a waiting manual fix as unsent after a daemon %s',
  async (stop) => {
    const { queue, store, send, open } = setup();
    const id = store.createThread({
      sessionId,
      root: '/r',
      path: 'a',
      fromLine: 1,
      toLine: 1,
      host: {
        host: 'github',
        hostName: 'GitHub',
        prUrl: 'https://github.com/acme/widgets/pull/5',
        threadId: 'ref',
        outdated: false,
      },
    });
    send.mockResolvedValueOnce(false);
    void queue.enqueue(sessionId, 'first', { label });
    const body = 'Keep the fallback.';
    const fix = queue.enqueue(sessionId, 'Fix the review comment. ' + body, {
      label: { from: 'owner', purpose: 'a comment on your work to act on' },
      commentId: id,
      manualFixBody: body,
      discussion: { key: 'repo', ref: 'ref' },
      beforeSubmit: () =>
        store.setPendingComment(id, { key: 'repo', ref: 'ref', askedAt: null, body }),
    });
    await queue.settle();
    const first = queue.pending(sessionId)!;
    expect(first).toMatchObject({ state: 'uncertain', count: 2 });
    expect(store.getThread(id)?.messages).toEqual([]);
    if (stop === 'shutdown') {
      await queue.stop();
      expect(await fix).toBe(false);
      expect(store.getThread(id)?.messages).toHaveLength(1);
    }

    const restored = open();
    restored.wake(sessionId);
    await restored.settle();
    expect(store.getThread(id)?.messages).toMatchObject([
      { authorName: 'You (not sent)', body, privateReplyPending: false },
    ]);
    expect(store.pendingComment(id)).toBeNull();
    expect(restored.pending(sessionId)).toMatchObject({
      id: first.id,
      count: 1,
      state: 'uncertain',
    });
    expect(send).toHaveBeenCalledOnce();
  },
);

it('does not retry an edited manual request after restart', async () => {
  const { queue, store, send, status, open } = setup();
  const id = store.createThread({ sessionId, root: '/r', path: 'x', fromLine: 1, toLine: 1 });
  const detail = prRead().detail;
  const ref = detail.comments[0]!.id;
  const refresh = (body: string) =>
    store.saveHostItem('repo', {
      kind: 'pr',
      title: 'PR',
      fetchedAt: 1,
      final: false,
      detail: { ...detail, comments: [{ ...detail.comments[0]!, body }] },
    });
  refresh('Please change this.');
  store.openDiscussion('repo', ref, 5);
  send.mockResolvedValueOnce(false);
  const old = queue.enqueue(sessionId, 'Fix this.', {
    label,
    commentId: id,
    discussion: { key: 'repo', ref },
    beforeSubmit: () =>
      store.setPendingComment(id, { key: 'repo', ref, askedAt: null, body: 'Fix this.' }),
  });
  await queue.settle();
  await queue.stop();
  expect(await old).toBe(false);
  writeFileSync(status.transcriptPath, '{}\n');
  refresh('Withdrawn.');
  const restored = open();
  restored.retry(sessionId, restored.pending(sessionId)!.id);
  await restored.settle();
  expect(send).toHaveBeenCalledOnce();
  expect(store.pendingComment(id)).toBeNull();
  expect(store.getThread(id)?.messages).toMatchObject([
    { authorName: 'You (not sent)', body: 'Fix this.' },
  ]);
  expect(store.requestsAwaitingAgent(sessionId)).toEqual([]);
  expect(restored.pending(sessionId)).toBeUndefined();
});

it.each(['replacement', 'truncation'])(
  'guards the latest retry against transcript %s after restart',
  async (change) => {
    const { queue, send, status, open } = setup();
    const file = status.transcriptPath;
    if (change === 'truncation') writeFileSync(file, '{}\n');
    send.mockResolvedValue(false);
    const old = queue.enqueue(sessionId, 'one', { label });
    await queue.settle();
    const id = queue.pending(sessionId)!.id;
    writeFileSync(file, '{}\n'.repeat(10));
    queue.retry(sessionId, id);
    await queue.settle();
    await queue.stop();
    expect(await old).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
    if (change === 'replacement') renameSync(file, file + '.old');
    writeFileSync(file, '{}\n'.repeat(change === 'replacement' ? 10 : 5));
    const restarted = open();
    expect(() => restarted.retry(sessionId, id)).toThrow(/transcript/);
    expect(restarted.pending(sessionId)?.state).toBe('uncertain');
    expect(send).toHaveBeenCalledTimes(2);
  },
);

it.each([true, false])(
  'retries a local follow-up only if the thread was already resolved (resolved %s)',
  async (resolved) => {
    const { queue, send, status, store, open } = setup();
    const id = store.createThread({
      sessionId,
      root: '/r',
      path: 'x',
      fromLine: 1,
      toLine: 1,
      resolved,
    });
    send.mockResolvedValueOnce(false);
    void queue.enqueue(sessionId, 'More changes', {
      label,
      commentId: id,
      beforeSubmit: () => store.setPendingComment(id, { local: 'More changes', at: 10 }),
    });
    await queue.settle();
    await queue.stop();
    if (!resolved) store.updateThread(id, { resolved: true });
    const restarted = open();
    writeFileSync(status.transcriptPath, '{}\n');
    restarted.retry(sessionId, restarted.pending(sessionId)!.id);
    await restarted.settle();
    expect(send).toHaveBeenCalledTimes(resolved ? 2 : 1);
    expect(restarted.pending(sessionId)).toBeUndefined();
  },
);

it.each([false, true])(
  'rejects only the closed thread’s own pending request after restart (replaced %s)',
  async (replaced) => {
    const { queue, store, send, status, open } = setup();
    const id = store.createThread({ sessionId, root: '/r', path: 'a', fromLine: 1, toLine: 1 });
    const previous = { local: 'First.', at: 10 };
    const newer = { local: 'Newer.', at: 30 };
    store.setPendingComment(id, previous);
    send.mockResolvedValueOnce(false);
    void queue.enqueue(sessionId, 'Follow-up.', {
      label,
      commentId: id,
      localComment: 'Follow-up.',
      beforeSubmit: () => store.setPendingComment(id, store.localComment(id, 'Follow-up.')),
    });
    await queue.settle();
    await queue.stop();
    store.updateThread(id, { resolved: true });
    if (replaced) store.setPendingComment(id, newer);
    writeFileSync(status.transcriptPath, '{}\n');
    const restored = open();
    restored.retry(sessionId, restored.pending(sessionId)!.id);
    await restored.settle();
    expect(send).toHaveBeenCalledOnce();
    expect(restored.pending(sessionId)).toBeUndefined();
    expect(store.pendingComment(id)).toEqual(replaced ? newer : previous);
    expect(store.getThread(id)).toMatchObject({
      resolved: true,
      messages: replaced ? [] : [{ authorName: 'You (not sent)', body: 'Follow-up.' }],
    });
  },
);

it('retries a new fix on a previously resolved host comment after restart', async () => {
  const { queue, send, status, store, open } = setup();
  const id = store.createThread({
    sessionId,
    root: '/r',
    path: 'x',
    fromLine: 1,
    toLine: 1,
    resolved: true,
  });
  const detail = prRead().detail;
  const ref = detail.comments[0]!.id;
  store.saveHostItem('repo', { kind: 'pr', title: 'PR', fetchedAt: 1, final: false, detail });
  store.openDiscussion('repo', ref, 5);
  send.mockResolvedValueOnce(false);
  void queue.enqueue(sessionId, 'Fix this again.', {
    label,
    commentId: id,
    manualFixBody: 'Fix this again.',
    discussion: { key: 'repo', ref },
    beforeSubmit: () =>
      store.setPendingComment(id, { key: 'repo', ref, askedAt: null, body: 'Fix this again.' }),
  });
  await queue.settle();
  await queue.stop();
  expect(store.getThread(id)?.messages).toEqual([]);
  writeFileSync(status.transcriptPath, '{}\n');
  const restarted = open();
  restarted.retry(sessionId, restarted.pending(sessionId)!.id);
  await restarted.settle();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![0].id).toBe(send.mock.calls[0]![0].id);
});

it('lets an owner message pass an uncertain fix on a vanished PR', async () => {
  const { store, send, status } = setup();
  const id = store.createThread({ sessionId, root: '/r', path: 'x', fromLine: 1, toLine: 1 });
  const ref = 'review';
  store.openDiscussion('repo', ref, 5);
  let available = true;
  const queue = new GeminiQueue(
    store,
    () => status,
    vi.fn(),
    process.env,
    send,
    undefined,
    undefined,
    () => available,
  );
  send.mockResolvedValueOnce(false);
  void queue.enqueue(sessionId, 'Fix this.', {
    label,
    commentId: id,
    discussion: { key: 'repo', ref },
    beforeSubmit: () =>
      store.setPendingComment(id, { key: 'repo', ref, askedAt: null, body: 'Fix this.' }),
  });
  await queue.settle();
  available = false;
  const other = queue.enqueue(sessionId, 'Hello', { label: { from: 'owner', purpose: 'answer' } });
  await queue.settle();
  expect(send).toHaveBeenCalledTimes(2);
  expect(await other).toBe(true);
  expect(queue.pending(sessionId)?.state).toBe('checking');
  available = true;
  writeFileSync(status.transcriptPath, '{}\n');
  queue.retry(sessionId, queue.pending(sessionId)!.id);
  await queue.settle();
  expect(send.mock.calls[2]![0].id).toBe(send.mock.calls[0]![0].id);
});

it('keeps a queued local message as unsent when the thread closes before recovery', async () => {
  const { queue, switchTo, store, open, send } = setup();
  const id = store.createThread({ sessionId, root: '/r', path: 'a', fromLine: 1, toLine: 1 });
  switchTo('fork');
  const pending = queue.enqueue(sessionId, 'Formatted comment', {
    label: { from: 'owner', purpose: 'comment' },
    commentId: id,
    localComment: 'Please fix.',
    beforeSubmit: vi.fn(),
  });
  await queue.stop();
  expect(await pending).toBe(false);
  store.updateThread(id, { resolved: true });
  switchTo('original');
  const restored = open();
  restored.wake(sessionId);
  await restored.settle();
  expect(send).not.toHaveBeenCalled();
  expect(store.getThread(id)).toMatchObject({
    resolved: true,
    messages: [{ authorName: 'You (not sent)', body: 'Please fix.', privateReplyPending: false }],
  });
  expect(restored.pending(sessionId)).toBeUndefined();
});
