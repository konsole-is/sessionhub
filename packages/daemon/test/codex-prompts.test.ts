import { appendFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import type { SessionAlert } from '@sessionhub/protocol';
import { manyGitCommands, waitTimeout } from '../../../test/timeouts.ts';
import * as regularFile from '../src/fs/regular-file.ts';
import { Scrollback } from '../src/pty/scrollback.ts';
import { client, daemon, home, hookEvent, startSession, useDaemon } from './daemon-suite.ts';

const question = { title: 'Pick one', options: ['A', 'B'] };
const collapsed = {
  lines: [
    '• Queued follow-up inputs',
    '  ? 1 question',
    '    shift+← to answer',
    '',
    '──────────',
    '› Ask anything',
    '──────────',
  ],
  cursorX: 2,
  cursorY: 5,
  rowBackground: [],
  printed: [],
  highlighted: [],
};
const menu = {
  lines: [
    '• Queued follow-up inputs',
    '',
    '  Pick one',
    '',
    '  › 1. A',
    '    2. B',
    '    3. Other',
    '',
    '  enter submit   ^] skip   shift+→ main prompt',
  ],
  highlighted: [4],
  cursorX: 46,
  cursorY: 8,
  rowBackground: [],
  printed: [],
};
const secondMenu = {
  ...menu,
  lines: menu.lines.map((s, i) =>
    i === 1 ? '  2 of 2' : s.replace('main prompt', 'prev question'),
  ),
};
const redrawn = { ...menu, printed: menu.lines.map(() => 20) };
const clippedEditor = {
  ...menu,
  lines: ['', '  Pick one', '  Type your answer', ''],
  cursorX: 2,
  cursorY: 2,
  highlighted: [],
};

async function setup() {
  const {
    session: { id },
    terminal,
  } = await startSession();
  const file = join(home, 'rollout.jsonl');
  writeFileSync(file, '');
  daemon.store.updateSession(id, { agent: 'codex', usesCodex: true, agentSessionId: 'thread' });
  const send = (event: string, turn = 't') =>
    client.request(
      'hooks.event',
      hookEvent(
        event,
        { session_id: 'thread', transcript_path: file, turn_id: turn },
        { agent: 'codex', sessionEnv: id },
      ),
    );
  await send('UserPromptSubmit');
  const alerts: SessionAlert[] = [];
  client.on('session.alert', (alert) => alerts.push(alert));
  const append = (item: unknown, turn = 't', timestamp = new Date().toISOString()) =>
    appendFileSync(
      file,
      JSON.stringify({
        type: 'event_msg',
        timestamp,
        payload: { type: 'item_completed', thread_id: 'thread', turn_id: turn, item },
      }) + '\n',
    );
  const ask = (
    call = 'a',
    questions: { title: string; options?: string[] }[] = [question],
    turn = 't',
    timestamp?: string,
  ) => append({ type: 'AgentMessage', id: call, delivery: 'async', questions }, turn, timestamp);
  const reply = (call = 'a') =>
    append({
      type: 'UserMessage',
      content: [
        {
          type: 'text',
          text:
            '<send_user_message_question_reply>\n' +
            JSON.stringify([
              {
                questionItemId: JSON.stringify(['request_user_input_async', call, 0]),
                answer: 'B',
              },
            ]) +
            '\n</send_user_message_question_reply>',
        },
      ],
    });
  const shown = () => daemon.overview(id).session;
  const choose = (questionId: string, option = 1) =>
    client.request('sessions.choose', { sessionId: id, questionId, option });
  return { id, terminal, file, send, ask, reply, alerts, shown, choose };
}

describe('pending Codex questions', manyGitCommands, () => {
  useDaemon();

  it('alerts once per group during work and retires only answered or interrupted questions', async () => {
    const { ask, reply, send, shown, alerts } = await setup();
    ask();
    ask();
    ask('b');
    await vi.waitFor(() => expect(alerts).toHaveLength(2), waitTimeout);
    const [a, b] = shown().pendingQuestions!;
    expect(shown().state).toBe('working');
    expect(alerts.map((x) => x.questionGroupId)).toEqual([a!.groupId, b!.groupId]);
    expect((await client.request('sessions.list', {}))[0]?.pendingQuestions).toEqual([a, b]);
    await send('PostToolUse');
    reply();
    await vi.waitFor(() => expect(shown().pendingQuestions).toEqual([b]), waitTimeout);
    await send('Interrupt');
    expect(shown().pendingQuestions).toBeUndefined();
    expect(alerts).toHaveLength(2);
  });

  it('retires just the interrupted questions when a later turn is already working', async () => {
    const { ask, send, shown } = await setup();
    ask();
    await send('UserPromptSubmit', 'second');
    ask('b', [question], 'second');
    daemon.sessions.codexPrompts.poll();
    const [, second] = shown().pendingQuestions!;
    expect(second).toBeDefined();
    await send('Interrupt', 't');
    expect(shown().pendingQuestions).toEqual([second]);
    expect(shown().state).toBe('working');
  });

  it.each(['owner', 'reply', 'ambiguous', 'permission', 'changed', 'confirmed'])(
    'rechecks the expanded queue when interrupted by %s',
    async (action) => {
      const { terminal, id, ask, reply, shown, choose } = await setup();
      vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(collapsed);
      const write = vi.spyOn(daemon.host, 'write').mockImplementation((_, data) => {
        if (data !== '\x1b[1;2D') return;
        screen.mockReturnValue(menu);
        if (action === 'owner') daemon.sessions.ownerTypes(terminal.id, '1');
        if (action === 'reply') reply();
        if (action === 'ambiguous') ask('b');
        if (action === 'permission')
          daemon.store.updateSession(id, {
            state: 'needs_you',
            attentionKind: 'permission',
            attention: 'Allow?',
          });
        if (action === 'changed')
          screen.mockReturnValue({
            ...menu,
            lines: menu.lines.map((line) => line.replace('Pick one', 'Different')),
          });
      });
      ask();
      daemon.sessions.codexPrompts.poll();
      const q = shown().pendingQuestions![0]!;
      expect(await choose(q.id)).toBe(action === 'confirmed');
      expect(write.mock.calls.map(([, input]) => input)).toEqual([
        '\x1b[1;2D',
        ...(action === 'confirmed' ? ['2'] : action === 'owner' ? ['1'] : []),
      ]);
    },
  );

  it('rejects a click while the terminal still shows the menu the owner just left', async () => {
    const { terminal, ask, shown, choose } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const q = shown().pendingQuestions![0]!;
    daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2C');
    daemon.sessions.codexPrompts.poll();
    expect(await choose(q.id)).toBe(false);
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '\x1b[1;2C');
    screen.mockReturnValue(collapsed);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions?.[0]?.status).toBe('ready');
  });

  it('blocks saved prompts in a new or clipped menu before the first poll', async () => {
    const { id, ask } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    expect(await daemon.sessions.sendPrompt(id, 'review', true)).toBe(false);
    screen.mockReturnValue({ ...menu, lines: menu.lines.slice(3) });
    expect(await daemon.sessions.sendPrompt(id, 'review', true)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('lets the main prompt take an independent end-of-turn answer with a folded queue', async () => {
    const { id, ask, shown } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(collapsed);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    daemon.store.updateSession(id, {
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Continue?',
      attentionOptions: ['Yes'],
    });
    expect(await daemon.sessions.chooseOption(id, 0)).toBe(true);
    expect(write.mock.calls[0]?.[1]).toBe('Yes');
    expect(shown().pendingQuestions).toHaveLength(1);
  });

  it('retires a skipped free-text question without relying on a choice marker', async () => {
    const { terminal, ask, shown } = await setup();
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...menu,
      lines: [...menu.lines.slice(0, 4), '  › ', menu.lines.at(-1)!],
      highlighted: [],
    });
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [{ title: 'Pick one' }]);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions?.[0]?.status).toBe('terminal');
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toBeUndefined();
  });

  it('skips the active free-text question while the title and draft are the only visible rows', async () => {
    const { terminal, ask, shown } = await setup();
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...clippedEditor,
      lines: ['', '  Pick one', '  draft', ''],
      cursorX: 7,
    });
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [{ title: 'First?' }, { title: 'Pick one' }]);
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    expect(shown().pendingQuestions?.map((q) => q.title)).toEqual(['First?']);
  });

  it.each([
    { layout: 'wrapped draft', lines: ['', '  Pick one', '  answer on', '  two rows', ''] },
    { layout: 'clipped title', lines: ['', '  Pick', '  draft', ''] },
    { layout: 'hidden title', lines: ['', '  draft', ''] },
    { layout: 'Other', lines: ['', '  Pick one', '  › 3. draft', ''] },
  ])(
    'releases the queued message and private draft after a clipped skip ($layout)',
    async ({ layout, lines }) => {
      const { id, terminal, ask, shown } = await setup();
      daemon.sessions.setInbox(id, null);
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
      const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const inputs = () => write.mock.calls.map(([, keys]) => keys);
      const sent = daemon.sessions.deliverToAgent(id, 'queued comment', {
        label: { from: 'sessionhub', purpose: 'test' },
      });
      await vi.waitFor(() => expect(inputs()).toEqual(['queued comment']), waitTimeout);
      daemon.sessions.ownerTypes(terminal.id, 'private draft');
      const other = layout === 'Other';
      ask('a', [other ? question : { title: question.title }]);
      screen.mockReturnValue(other ? menu : clippedEditor);
      daemon.sessions.codexPrompts.poll();
      const answer = layout === 'wrapped draft' ? 'answer on two rows' : other ? '3draft' : 'draft';
      daemon.sessions.ownerTypes(terminal.id, answer);
      screen.mockReturnValue({
        ...clippedEditor,
        lines,
        cursorY: lines.length - 2,
        cursorX: lines.at(-2)!.length,
      });
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions?.[0]?.status).toBe('terminal');
      daemon.sessions.ownerTypes(terminal.id, '\x1d');
      expect(inputs()).toEqual(['queued comment', answer, '\x1d']);
      expect(shown().pendingQuestions).toBeUndefined();
      screen.mockReturnValue(null);
      daemon.sessions.codexPrompts.poll();
      expect(await sent).toBe(true);
      await vi.waitFor(
        () => expect(inputs()).toEqual(['queued comment', answer, '\x1d', '\r', 'private draft']),
        waitTimeout,
      );
    },
  );

  it('keeps the active question when resizing hides its title among several pending questions', async () => {
    const { terminal, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(clippedEditor);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [{ title: 'First?' }, { title: question.title }]);
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, 'draft');
    screen.mockReturnValue({
      ...clippedEditor,
      lines: ['', '  draft', ''],
      cursorY: 1,
      cursorX: 7,
    });
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    expect(shown().pendingQuestions?.map((q) => q.title)).toEqual(['First?']);
  });

  it('skips the active question after a resize shows only the shared title prefix', async () => {
    const { terminal, ask, shown } = await setup();
    const longer = 'Pick one of these sites';
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...clippedEditor,
      lines: [
        menu.lines[0]!,
        '  2 of 2',
        '  ' + longer,
        '  Type your answer',
        secondMenu.lines.at(-1)!,
      ],
      cursorY: 3,
    });
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [{ title: 'Pick one' }, { title: longer }]);
    daemon.sessions.codexPrompts.poll();
    screen.mockReturnValue(clippedEditor);
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    expect(shown().pendingQuestions?.map((q) => q.title)).toEqual(['Pick one']);
  });

  it('remembers the skip when a clipped editor redraws before its question record arrives', async () => {
    const { terminal, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(collapsed);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const timestamp = new Date().toISOString();
    daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D');
    screen.mockReturnValue({ ...clippedEditor, printed: [0, 20, 20] });
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    screen.mockReturnValue(null);
    ask('a', [{ title: 'Pick one' }], 't', timestamp);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toBeUndefined();
  });

  it('uses the queue position to skip the second of two identical questions', async () => {
    const { terminal, ask, shown } = await setup();
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(secondMenu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [question, question]);
    daemon.sessions.codexPrompts.poll();
    const [first] = shown().pendingQuestions!;
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([first]);
  });

  it('retires a question skipped locally without a transcript reply', async () => {
    const { terminal, ask, shown, choose } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const q = shown().pendingQuestions![0]!;
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toBeUndefined();
    expect(await choose(q.id)).toBe(false);
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '\x1d');
  });

  it('stops rereading skipped groups after Stop even when a skip precedes its record', async () => {
    const { terminal, file, ask, send, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...menu,
      lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
    });
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a');
    daemon.sessions.codexPrompts.poll();
    const timestamp = new Date().toISOString();
    daemon.sessions.ownerTypes(terminal.id, '\x1d\x1d');
    screen.mockReturnValue(null);
    ask('b', [question], 't', timestamp);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toBeUndefined();
    await send('Stop');

    await send('UserPromptSubmit', 'next');
    ask('c', [{ title: 'Still open?' }], 'next');
    const read = vi.spyOn(regularFile, 'readRegularFile');
    daemon.sessions.codexPrompts.poll();
    const reads = read.mock.calls.filter(([path]) => path === file);
    read.mockRestore();
    expect(reads).toHaveLength(1);
    await send('Stop', 'next');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions?.map((q) => q.title)).toEqual(['Still open?']);
  });

  it('does not send a digit into Other before the free-text editor appears', async () => {
    const { terminal, ask, shown, choose } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const q = shown().pendingQuestions![0]!;
    daemon.sessions.ownerTypes(terminal.id, '3');
    daemon.sessions.codexPrompts.poll();
    expect(await choose(q.id)).toBe(false);
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '3');
    expect(shown().pendingQuestions?.[0]?.status).toBe('terminal');
  });

  it.each(['clipped', 'redrawing', 'missing footer'])(
    'clears the only question skipped while %s',
    async (state) => {
      const { terminal, id, ask, shown } = await setup();
      vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
      vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      ask();
      daemon.sessions.codexPrompts.poll();
      const lines = state === 'clipped' ? menu.lines.slice(3) : menu.lines.slice(0, -2);
      screen.mockReturnValue(state === 'redrawing' ? null : { ...menu, lines });
      daemon.sessions.ownerTypes(terminal.id, '\x1d');
      screen.mockReturnValue({ ...collapsed, lines: collapsed.lines.slice(3) });
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions).toBeUndefined();
      expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(false);
    },
  );

  it('keeps draft tracking and saved prompts when an ordinary message quotes the heading', async () => {
    const { id } = await setup();
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...collapsed,
      lines: [menu.lines[0]!, 'Just a message', ...collapsed.lines.slice(3)],
    });
    expect(daemon.sessions.codexPrompts.ownerInput(id, 'a')).toEqual({ write: 'a', draft: 'a' });
    expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(false);
  });

  it('refuses automated input when the live menu appears before its transcript record', async () => {
    const { id } = await setup();
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    expect(await daemon.sessions.sendPrompt(id, '2', true)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses a click after the owner already selected in the terminal', async () => {
    const { terminal, ask, shown, choose } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const q = shown().pendingQuestions![0]!;
    daemon.sessions.ownerTypes(terminal.id, '1');
    expect(await choose(q.id)).toBe(false);
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '1');
  });

  it('rejects a click after Ctrl+C before the interrupt hook or menu redraw', async () => {
    const { terminal, ask, shown, choose, send } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const original = shown().pendingQuestions![0]!;
    expect(original.status).toBe('ready');
    daemon.sessions.ownerTypes(terminal.id, '\x03');
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(terminal.id, '\x03'), waitTimeout);
    expect(await choose(original.id)).toBe(false);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([{ ...original, status: 'terminal' }]);
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '\x03');
    await send('Interrupt');
    expect(shown().pendingQuestions).toBeUndefined();
    await send('UserPromptSubmit', 'next');
    ask('b', [question], 'next');
    daemon.sessions.codexPrompts.poll();
    const next = shown().pendingQuestions![0]!;
    expect(await choose(next.id)).toBe(false);
    screen.mockReturnValue(redrawn);
    daemon.sessions.codexPrompts.poll();
    expect(await choose(next.id)).toBe(true);
    expect(write).toHaveBeenLastCalledWith(terminal.id, '2');
  });

  it('rejects an in-flight choice when the owner presses Ctrl+C during the foreground check', async () => {
    const { id, terminal, ask, shown } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const original = shown().pendingQuestions![0]!;
    expect(original.status).toBe('ready');
    const click = daemon.sessions.codexPrompts.choose(id, original.id, 1);
    daemon.sessions.ownerTypes(terminal.id, '\x03');
    expect(await click).toBe(false);
    await vi.waitFor(
      () => expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '\x03'),
      waitTimeout,
    );
  });

  it('skips the new question when the owner advances and skips before the next frame', async () => {
    const { terminal, ask, shown } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...menu,
      lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
    });
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [question, question]);
    daemon.sessions.codexPrompts.poll();
    const [first] = shown().pendingQuestions!;
    daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D');
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    screen.mockReturnValue(redrawn);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([{ ...first, status: 'ready' }]);
  });

  it('applies two successive skips to both questions before the next frame', async () => {
    const { terminal, id, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...menu,
      lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
    });
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [question, question]);
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    screen.mockReturnValue(null);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toBeUndefined();
    expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(false);
  });

  it('navigates a newly extended queue before the next poll', async () => {
    const { terminal, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const original = shown().pendingQuestions![0]!.id;
    ask('b');
    const draw = (position: number) =>
      screen.mockReturnValue({
        ...menu,
        lines: menu.lines.map((s, i) => (i === 1 ? '  ' + position + ' of 2' : s)),
      });
    draw(1);
    daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D');
    draw(2);
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    screen.mockReturnValue(menu);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions?.map((q) => q.id)).toEqual([original]);
  });

  it('matches a skip when Codex has added a question since the last poll', async () => {
    const { terminal, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    ask('b', [{ title: 'Next?' }]);
    screen.mockReturnValue({
      ...menu,
      lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
    });
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions?.map((q) => q.title)).toEqual(['Next?']);
  });

  it('keeps a queued message behind a folded free-text question until the owner skips it', async () => {
    const { id, terminal, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...menu,
      lines: [...menu.lines.slice(0, 4), '  › ', menu.lines.at(-1)!],
      highlighted: [],
    });
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [{ title: 'Pick one' }]);
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.setInbox(id, null);
    const blocked = vi.spyOn(daemon.sessions.codexPrompts, 'blocksInput');
    const controller = new AbortController();
    const sent = daemon.sessions.deliverToAgent(id, 'queued comment', {
      label: { from: 'sessionhub', purpose: 'test' },
      signal: controller.signal,
    });
    try {
      await vi.waitFor(() => expect(blocked.mock.calls.length).toBeGreaterThan(1), waitTimeout);
      expect(write).not.toHaveBeenCalled();
      daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2C');
      screen.mockReturnValue(collapsed);
      daemon.sessions.codexPrompts.poll();
      expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(true);
      expect(shown().pendingQuestions?.[0]?.status).toBe('terminal');
      daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D');
      screen.mockReturnValue(clippedEditor);
      daemon.sessions.ownerTypes(terminal.id, '\x1d');
      screen.mockReturnValue(null);
      daemon.sessions.codexPrompts.poll();
      await vi.waitFor(
        () => expect(write.mock.calls.some(([, s]) => s.includes('queued comment'))).toBe(true),
        waitTimeout,
      );
      expect(await sent).toBe(true);
      expect(shown().pendingQuestions).toBeUndefined();
    } finally {
      controller.abort();
    }
  });

  it('retains the active question of a batch for a skip during redraw', async () => {
    const { terminal, ask, shown } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(secondMenu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [{ title: 'First?' }, question]);
    daemon.sessions.codexPrompts.poll();
    const [first, second] = shown().pendingQuestions!;
    expect(second?.status).toBe('ready');
    screen.mockReturnValue(null);
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([first]);
  });

  it.each(['visible', 'redrawing'])(
    'keeps the next question answerable after a terminal choice while %s',
    async (state) => {
      const { terminal, ask, reply, shown } = await setup();
      vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
      vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
      vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      ask();
      daemon.sessions.codexPrompts.poll();
      if (state === 'redrawing') screen.mockReturnValue(null);
      daemon.sessions.ownerTypes(terminal.id, '1');
      reply();
      ask('b');
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions?.[0]?.status).toBe('terminal');
      screen.mockReturnValue(redrawn);
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions?.[0]?.status).toBe('ready');
    },
  );

  it('skips the visible second question while its transcript line is still incomplete', async () => {
    const { terminal, file, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const first = shown().pendingQuestions![0]!.id;
    appendFileSync(
      file,
      JSON.stringify({
        type: 'event_msg',
        timestamp: new Date().toISOString(),
        payload: {
          type: 'item_completed',
          thread_id: 'thread',
          turn_id: 't',
          item: { type: 'AgentMessage', id: 'b', delivery: 'async', questions: [question] },
        },
      }),
    );
    screen.mockReturnValue(secondMenu);
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    appendFileSync(file, '\n');
    screen.mockReturnValue(menu);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions?.map((q) => q.id)).toEqual([first]);
  });

  it('remembers a skip before the first question reaches the transcript', async () => {
    const { terminal, ask, shown, alerts } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    const timestamp = new Date().toISOString();
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    screen.mockReturnValue(null);
    ask('a', [question], 't', timestamp);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toBeUndefined();
    expect(alerts).toHaveLength(0);
  });

  it('blocks automated input during the first redraw before the transcript arrives', async () => {
    const { id } = await setup();
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue('redrawing');
    expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(true);
  });

  it('treats a digit typed as the queue opens as a terminal answer', async () => {
    const { id, ask, shown, choose, reply } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(collapsed);
    const owner = vi.fn();
    vi.spyOn(daemon.host, 'write').mockImplementation((_, data) => {
      if (data === '\x1b[1;2D') owner(daemon.sessions.codexPrompts.ownerInput(id, '1'));
    });
    ask();
    daemon.sessions.codexPrompts.poll();
    expect(await choose(shown().pendingQuestions![0]!.id)).toBe(false);
    expect(owner).toHaveBeenCalledWith({ write: '1', draft: '' });
    reply();
    ask('b');
    screen.mockReturnValue(redrawn);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions?.[0]?.status).toBe('ready');
  });

  it('sends one digit only to the matching live menu and waits for confirmation', async () => {
    const { terminal, ask, shown, choose, reply } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    await vi.waitFor(
      () => expect(shown().pendingQuestions?.[0]?.status).toBe('ready'),
      waitTimeout,
    );
    const { id } = shown().pendingQuestions![0]!;
    screen.mockReturnValue(null);
    expect(await choose(id)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    screen.mockReturnValue(menu);
    await vi.waitFor(
      () => expect(shown().pendingQuestions?.[0]?.status).toBe('ready'),
      waitTimeout,
    );
    expect(await choose(id)).toBe(true);
    expect(await choose(id)).toBe(false);
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '2');
    expect(shown().pendingQuestions?.[0]?.status).toBe('sending');
    reply();
    await vi.waitFor(() => expect(shown().pendingQuestions).toBeUndefined(), waitTimeout);
    expect(await choose(id)).toBe(false);
  });

  it('holds a key during an ordinary redraw until the saved prompt is submitted', async () => {
    const { id, terminal } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
    const written = Promise.withResolvers<void>();
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => written.resolve());
    const sent = daemon.sessions.sendPrompt(id, 'review', true);
    await Promise.race([written.promise, sent]);
    screen.mockReturnValue('redrawing');
    daemon.sessions.ownerTypes(terminal.id, 'x');
    screen.mockReturnValue(null);
    expect(await sent).toBe(true);
    await vi.waitFor(
      () => expect(write.mock.calls.map(([, s]) => s)).toEqual(['review', '\r', 'x']),
      waitTimeout,
    );
  });

  it.each(
    ['before', 'after'].flatMap((timing) =>
      [
        'choice',
        'redrawing',
        'opening',
        'text',
        'Other',
        'Enter',
        'clipped Enter',
        'highlighted Other',
      ].map((answer) => ({ timing, answer })),
    ),
  )(
    'skips the next question $timing redraw while the $answer answer is in flight',
    async ({ timing, answer }) => {
      const { id, terminal, ask, shown, reply } = await setup();
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
        ...menu,
        lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
      });
      const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      ask('a', [answer === 'text' ? { title: question.title } : question, { title: 'What next?' }]);
      daemon.sessions.codexPrompts.poll();
      if (answer === 'redrawing') screen.mockReturnValue('redrawing');
      if (answer === 'opening') {
        screen.mockReturnValue({
          ...collapsed,
          lines: collapsed.lines.map((s, i) => (i === 1 ? '  ? 2 questions' : s)),
        });
        daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D');
      }
      if (answer.endsWith('Enter')) {
        screen.mockReturnValue(
          answer === 'Enter'
            ? 'redrawing'
            : {
                ...menu,
                lines: ['    2. B', '    3. Other', menu.lines.at(-1)!],
                highlighted: [],
              },
        );
        daemon.sessions.ownerTypes(terminal.id, '\r');
        await vi.waitFor(() => expect(write).toHaveBeenCalledWith(terminal.id, '\r'), waitTimeout);
      } else if (answer === 'text' || answer.endsWith('Other')) {
        if (answer === 'Other') daemon.sessions.ownerTypes(terminal.id, '3');
        if (answer === 'highlighted Other') {
          screen.mockReturnValue({
            ...menu,
            lines: [
              menu.lines[0]!,
              '  1 of 2',
              '  Pick one',
              '',
              '    1. A',
              '    2. B',
              '  › 3. Other',
              menu.lines.at(-1)!,
            ],
            highlighted: [6],
          });
          daemon.sessions.ownerTypes(terminal.id, '\r');
          await vi.waitFor(
            () => expect(write).toHaveBeenCalledWith(terminal.id, '\r'),
            waitTimeout,
          );
          expect(shown().pendingQuestions?.[0]?.status).toBe('terminal');
          write.mockClear();
        }
        screen.mockReturnValue({
          ...menu,
          lines: [menu.lines[0]!, '  1 of 2', '  Pick one', '', '  › ', menu.lines.at(-1)!],
          highlighted: [],
        });
        daemon.sessions.ownerTypes(terminal.id, 'custom answer');
        daemon.sessions.ownerTypes(terminal.id, '\r');
        await vi.waitFor(() => expect(write).toHaveBeenCalledWith(terminal.id, '\r'), waitTimeout);
      } else daemon.sessions.ownerTypes(terminal.id, '2');
      if (timing === 'after')
        screen.mockReturnValue({
          ...menu,
          lines: [...menu.lines.slice(0, 2), '  What next?', '', '  › ', menu.lines.at(-1)!],
          highlighted: [],
        });
      daemon.sessions.ownerTypes(terminal.id, '\x1d');
      await vi.waitFor(() => expect(write).toHaveBeenCalledWith(terminal.id, '\x1d'), waitTimeout);
      expect(shown().pendingQuestions?.map((q) => q.title)).toEqual(['Pick one']);
      screen.mockReturnValue(null);
      reply();
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions).toBeUndefined();
      expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(false);
    },
  );

  it('never applies an extra skip of the last question to a future group', async () => {
    const { terminal, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    screen.mockReturnValue(null);
    daemon.sessions.codexPrompts.poll();
    ask('b');
    screen.mockReturnValue(menu);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toHaveLength(1);
  });

  it.each(['visible', 'redrawing', 'batched'])(
    'lets the owner open and skip a folded question between queued text and Enter (%s)',
    async (frame) => {
      const { id, ask, terminal } = await setup();
      daemon.sessions.setInbox(id, null);
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
      const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const blocked = vi.spyOn(daemon.sessions.codexPrompts, 'blocksInput');
      const sent = daemon.sessions.deliverToAgent(id, 'queued comment', {
        label: { from: 'sessionhub', purpose: 'test' },
      });
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1), waitTimeout);
      ask();
      screen.mockReturnValue(collapsed);
      daemon.sessions.codexPrompts.poll();
      await vi.waitFor(
        () => expect(blocked.mock.results.some((r) => r.value === true)).toBe(true),
        waitTimeout,
      );
      expect(write).toHaveBeenCalledTimes(1);
      if (frame === 'redrawing') {
        screen.mockReturnValue('redrawing');
        daemon.sessions.ownerTypes(terminal.id, '\x1d');
      }
      const draft = frame === 'batched' ? 'private draft' : '';
      daemon.sessions.ownerTypes(terminal.id, draft + '\x1b[1;2D');
      screen.mockReturnValue(collapsed);
      daemon.sessions.codexPrompts.poll();
      await vi.waitFor(
        () => expect(write).toHaveBeenLastCalledWith(terminal.id, '\x1b[1;2D'),
        waitTimeout,
      );
      screen.mockReturnValue(menu);
      daemon.sessions.ownerTypes(terminal.id, '\x1d');
      screen.mockReturnValue(null);
      daemon.sessions.codexPrompts.poll();
      expect(await sent).toBe(true);
      if (draft)
        await vi.waitFor(
          () => expect(write).toHaveBeenLastCalledWith(terminal.id, draft),
          waitTimeout,
        );
      expect(write.mock.calls.map(([, s]) => s)).toEqual([
        'queued comment',
        '\x1b[1;2D',
        '\x1d',
        '\r',
        ...(draft ? [draft] : []),
      ]);
    },
  );

  it.each(['terminal', 'thread'])(
    'rejects the same visible menu on a replacement %s',
    async (replaced) => {
      const { id, terminal, ask, shown, choose } = await setup();
      vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(collapsed);
      const generation = daemon.host.generationOf(terminal.id)!;
      const write = vi.spyOn(daemon.host, 'write').mockImplementation((_, data) => {
        if (data !== '\x1b[1;2D') return;
        screen.mockReturnValue(menu);
        if (replaced === 'thread') daemon.store.updateSession(id, { agentSessionId: 'new' });
        else vi.spyOn(daemon.host, 'generationOf').mockReturnValue(generation + 1);
      });
      ask();
      daemon.sessions.codexPrompts.poll();
      const q = shown().pendingQuestions![0]!;
      expect(await choose(q.id)).toBe(false);
      expect(shown().pendingQuestions).toBeUndefined();
      expect(await choose(q.id)).toBe(false);
      expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '\x1b[1;2D');
    },
  );

  it.each(['2', '\x1d'])('keeps a draft typed just after the last menu key %j', async (key) => {
    const { id, terminal, ask, reply } = await setup();
    daemon.sessions.setInbox(id, null);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, key);
    daemon.sessions.ownerTypes(terminal.id, 'private draft');
    if (key === '2') reply();
    screen.mockReturnValue(null);
    daemon.sessions.codexPrompts.poll();
    expect(daemon.sessions.takesMessage(id, 'review')).toBe(false);
  });

  it.each(['between', 'after'])(
    'matches consecutive skips when the record arrives %s those keys',
    async (when) => {
      const { terminal, ask, shown } = await setup();
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
        ...menu,
        lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
      });
      vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const timestamp = new Date().toISOString();
      daemon.sessions.ownerTypes(terminal.id, '\x1d');
      if (when === 'between') ask('a', [question, question], 't', timestamp);
      daemon.sessions.ownerTypes(terminal.id, '\x1d');
      screen.mockReturnValue(null);
      if (when === 'after') ask('a', [question, question], 't', timestamp);
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions).toBeUndefined();
    },
  );

  it('skips the visible question if another record arrives ahead of the redraw', async () => {
    const { terminal, ask, shown, choose } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const first = shown().pendingQuestions![0]!.id;
    ask('b');
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toHaveLength(1);
    const second = shown().pendingQuestions![0]!;
    expect(second.id).not.toBe(first);
    expect(await choose(second.id)).toBe(false);
    expect(second.status).toBe('terminal');
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '\x1d');
    screen.mockReturnValue(redrawn);
    daemon.sessions.codexPrompts.poll();
    expect(await choose(second.id)).toBe(true);
    expect(write).toHaveBeenLastCalledWith(terminal.id, '2');
  });

  it('keeps focus on Other when Down and Enter arrive before the next frame', async () => {
    const { terminal, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...menu,
      lines: [
        menu.lines[0]!,
        '  1 of 2',
        '  Pick one',
        '',
        '    1. A',
        '  › 2. B',
        '    3. Other',
        menu.lines.at(-1)!,
      ],
      highlighted: [5],
    });
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [question, { title: 'What next?' }]);
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '\x1b[B');
    daemon.sessions.ownerTypes(terminal.id, '\r');
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(terminal.id, '\r'), waitTimeout);
    screen.mockReturnValue({
      ...menu,
      lines: [menu.lines[0]!, '  1 of 2', '  Pick one', '', '  › ', menu.lines.at(-1)!],
      highlighted: [],
    });
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(terminal.id, '\x1d'), waitTimeout);
    expect(shown().pendingQuestions?.map((q) => q.title)).toEqual(['What next?']);
  });

  it('keeps rapid keyboard answers out of the draft while the folded queue redraws', async () => {
    const { id, terminal, ask, reply } = await setup();
    daemon.sessions.setInbox(id, null);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(collapsed);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    screen.mockReturnValue('redrawing');
    daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D');
    daemon.sessions.ownerTypes(terminal.id, '1');
    reply();
    screen.mockReturnValue(null);
    daemon.sessions.codexPrompts.poll();
    expect(daemon.sessions.takesMessage(id, 'review')).toBe(true);
  });

  it.each(['before', 'after', 'during redraw'])(
    'matches a choice and skip with a delayed record (%s)',
    async (when) => {
      const { id, terminal, ask, shown, reply } = await setup();
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
      vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      ask();
      daemon.sessions.codexPrompts.poll();
      const timestamp = new Date().toISOString();
      screen.mockReturnValue({
        ...menu,
        lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
      });
      daemon.sessions.ownerTypes(terminal.id, '1');
      if (when === 'before') ask('b', [question], 't', timestamp);
      screen.mockReturnValue(when === 'during redraw' ? 'redrawing' : menu);
      daemon.sessions.ownerTypes(terminal.id, '\x1d');
      if (when !== 'before') ask('b', [question], 't', timestamp);
      screen.mockReturnValue(null);
      reply();
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions).toBeUndefined();
      expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(false);
    },
  );

  it('keeps an open question when an approval takes the next key during redraw', async () => {
    const { id, terminal, ask, shown } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const original = shown().pendingQuestions![0]!;
    expect(original.status).toBe('ready');
    daemon.store.updateSession(id, {
      state: 'needs_you',
      attentionKind: 'permission',
      attention: 'Allow?',
    });
    screen.mockReturnValue('redrawing');
    daemon.sessions.ownerTypes(terminal.id, '1');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([{ ...original, status: 'terminal' }]);
    daemon.store.updateSession(id, { state: 'working', attentionKind: null, attention: null });
    screen.mockReturnValue(menu);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([original]);
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    expect(shown().pendingQuestions).toBeUndefined();
  });

  it('navigates and skips before the new question has an ID or a new frame', async () => {
    const { terminal, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const first = shown().pendingQuestions![0]!.id;
    const timestamp = new Date().toISOString();
    screen.mockReturnValue({
      ...menu,
      lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
    });
    daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D');
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    ask('b', [question], 't', timestamp);
    screen.mockReturnValue(menu);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions?.map((q) => q.id)).toEqual([first]);
  });

  it('recognizes a skip on the visible menu before the approved tool finishes', async () => {
    const { terminal, ask, shown, send } = await setup();
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    await send('PermissionRequest');
    expect(shown().attentionKind).toBe('permission');
    screen.mockReturnValue(redrawn);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions?.[0]?.status).toBe('terminal');
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    expect(shown().pendingQuestions).toBeUndefined();
  });

  it.each(
    ['skip', 'fold', 'answer', 'combined skip and draft'].flatMap((action) =>
      ['visible', 'redrawing'].map((frame) => ({ action, frame })),
    ),
  )(
    'keeps draft text separate from a waiting message after $action while $frame',
    async ({ action, frame }) => {
      const { id, terminal, ask, reply } = await setup();
      daemon.sessions.setInbox(id, null);
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
      const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const blocked = vi.spyOn(daemon.sessions.codexPrompts, 'blocksInput');
      const sent = daemon.sessions.deliverToAgent(id, 'queued comment', {
        label: { from: 'sessionhub', purpose: 'test' },
      });
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1), waitTimeout);
      ask();
      screen.mockReturnValue(menu);
      daemon.sessions.codexPrompts.poll();
      await vi.waitFor(
        () => expect(blocked.mock.results.some((r) => r.value === true)).toBe(true),
        waitTimeout,
      );
      const key = action === 'fold' ? '\x1b[1;2C' : action === 'answer' ? '2' : '\x1d';
      if (frame === 'redrawing') screen.mockReturnValue('redrawing');
      const combined = action === 'combined skip and draft';
      daemon.sessions.ownerTypes(terminal.id, combined ? key + 'private draft' : key);
      expect(write).toHaveBeenLastCalledWith(terminal.id, key);
      if (!combined) daemon.sessions.ownerTypes(terminal.id, 'private draft');
      if (action === 'answer') reply();
      screen.mockReturnValue(action === 'fold' ? collapsed : null);
      daemon.sessions.codexPrompts.poll();
      if (action === 'fold') {
        expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(true);
        reply();
        screen.mockReturnValue(null);
        daemon.sessions.codexPrompts.poll();
      }
      expect(await sent).toBe(true);
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(4), waitTimeout);
      expect(write.mock.calls.map(([, s]) => s)).toEqual([
        'queued comment',
        key,
        '\r',
        'private draft',
      ]);
    },
  );

  it.each(['before skip', 'after skip', 'with reply'])(
    'matches a choice made before the first transcript record arrives (%s)',
    async (timing) => {
      const { id, terminal, ask, reply, shown } = await setup();
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
        ...menu,
        lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
      });
      vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const timestamp = new Date().toISOString();
      const batch = () => ask('a', [question, question], 't', timestamp);
      daemon.sessions.ownerTypes(terminal.id, '1');
      if (timing !== 'after skip') batch();
      if (timing === 'with reply') reply();
      screen.mockReturnValue(menu);
      daemon.sessions.ownerTypes(terminal.id, '\x1d');
      if (timing === 'after skip') batch();
      if (timing !== 'with reply') reply();
      screen.mockReturnValue(null);
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions).toBeUndefined();
      expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(false);
    },
  );

  it.each(['text', 'Other', 'during typing'])(
    'matches a typed answer and skip when the batch is late (%s)',
    async (timing) => {
      const { terminal, ask, reply, shown } = await setup();
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
        ...menu,
        lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
      });
      const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const timestamp = new Date().toISOString();
      const first = timing === 'Other' ? question : { title: question.title };
      const batch = () => ask('a', [first, question], 't', timestamp);
      if (timing === 'Other') daemon.sessions.ownerTypes(terminal.id, '3');
      screen.mockReturnValue({
        ...menu,
        lines: [menu.lines[0]!, '  1 of 2', '  Pick one', '', '  › ', menu.lines.at(-1)!],
        highlighted: [],
      });
      daemon.sessions.ownerTypes(terminal.id, 'my answer');
      if (timing === 'during typing') batch();
      daemon.sessions.ownerTypes(terminal.id, '\r');
      await vi.waitFor(() => expect(write).toHaveBeenCalledWith(terminal.id, '\r'), waitTimeout);
      if (timing !== 'during typing') batch();
      screen.mockReturnValue(menu);
      daemon.sessions.ownerTypes(terminal.id, '\x1d');
      reply();
      screen.mockReturnValue(null);
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions).toBeUndefined();
    },
  );

  it('keeps a skip from the new turn when an earlier interrupt arrives late', async () => {
    const { terminal, ask, send, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    await send('UserPromptSubmit', 'second');
    const timestamp = new Date().toISOString();
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    screen.mockReturnValue(null);
    await send('Interrupt', 't');
    ask('b', [question], 'second', timestamp);
    daemon.sessions.codexPrompts.poll();
    expect(shown().state).toBe('working');
    expect(shown().pendingQuestions).toBeUndefined();
  });

  it.each(['text', 'Enter', 'menu'])(
    'rechecks the screen after a redraw before sending saved prompt input (%s)',
    async (when) => {
      const { id } = await setup();
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
      if (when === 'text') screen.mockReturnValueOnce('redrawing');
      const write = vi.spyOn(daemon.host, 'write').mockImplementation((_, data) => {
        if (data === 'review' && when !== 'text') {
          screen.mockReturnValueOnce('redrawing');
          if (when === 'menu') screen.mockReturnValue(menu);
        }
      });
      expect(await daemon.sessions.sendPrompt(id, 'review', true)).toBe(when !== 'menu');
      expect(write.mock.calls.map(([, data]) => data)).toEqual(
        when === 'menu' ? ['review'] : ['review', '\r'],
      );
    },
  );

  it('clears both cards when two skips arrive in a single terminal write', async () => {
    const { terminal, id, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...menu,
      lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
    });
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [question, question]);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toHaveLength(2);
    daemon.sessions.ownerTypes(terminal.id, '\x1d\x1d');
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '\x1d\x1d');
    screen.mockReturnValue(null);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toBeUndefined();
    expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(false);
  });

  it('tracks a choice followed by a skip and a draft in the same write', async () => {
    const { terminal, id, ask, reply, shown } = await setup();
    daemon.sessions.setInbox(id, null);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...menu,
      lines: menu.lines.map((s, i) => (i === 1 ? '  1 of 2' : s)),
    });
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [question, question]);
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '2\x1dprivate draft');
    expect(shown().pendingQuestions?.map((q) => q.status)).toEqual(['sending']);
    reply();
    screen.mockReturnValue(null);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toBeUndefined();
    expect(daemon.sessions.takesMessage(id, 'review')).toBe(false);
  });

  it('keeps pasted keys and terminal reports intact before a real choice', async () => {
    const { terminal, ask, shown } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const original = shown().pendingQuestions![0]!;
    expect(original.status).toBe('ready');
    const first = '\x1b[200~1\x1d\x03\r';
    const last = '\x1d\x1b[201~\x1b[1;2R\x1b]11;rgb:1/2/3\x07\x1b[M 12';
    daemon.sessions.ownerTypes(terminal.id, first);
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    daemon.sessions.ownerTypes(terminal.id, last);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(3), waitTimeout);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([original]);
    const choice = '\x1b[?1;2c\x1b[B\x1b[13u';
    daemon.sessions.ownerTypes(terminal.id, choice);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(4), waitTimeout);
    expect(shown().pendingQuestions).toEqual([{ ...original, status: 'sending' }]);
    expect(write.mock.calls.map(([, data]) => data)).toEqual([first, '\x1d', last, choice]);
  });

  it('submits pasted free text only on the following Enter and skips the next question', async () => {
    const { terminal, ask, shown } = await setup();
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...menu,
      lines: [menu.lines[0]!, '  1 of 2', '  Details?', '', '  › ', menu.lines.at(-1)!],
      highlighted: [],
    });
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [{ title: 'Details?' }, question]);
    daemon.sessions.codexPrompts.poll();
    const input = '\x1b[200~1\r\x1d\x1b[201~\r\x1d';
    daemon.sessions.ownerTypes(terminal.id, input);
    await vi.waitFor(
      () => expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, input),
      waitTimeout,
    );
    expect(shown().pendingQuestions).toMatchObject([{ title: 'Details?', status: 'sending' }]);
  });

  it('reads the first question when a skip and draft arrive during redraw', async () => {
    const { terminal, id, ask, shown } = await setup();
    daemon.sessions.setInbox(id, null);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue('redrawing');
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.ownerTypes(terminal.id, '\x1ddraft');
    screen.mockReturnValue(null);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toBeUndefined();
    expect(daemon.sessions.takesMessage(id, 'review')).toBe(false);
  });

  it('protects a draft typed on a replacement terminal before its first hook or poll', async () => {
    const { id, terminal, ask } = await setup();
    daemon.sessions.setInbox(id, null);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const generation = daemon.host.generationOf(terminal.id)!;
    vi.spyOn(daemon.host, 'generationOf').mockReturnValue(generation + 1);
    screen.mockReturnValue(null);
    daemon.store.updateSession(id, { state: 'starting' });
    daemon.sessions.ownerTypes(terminal.id, 'private draft');
    daemon.store.updateSession(id, { state: 'working' });
    daemon.sessions.codexPrompts.poll();
    expect(daemon.sessions.takesMessage(id, 'review')).toBe(false);
  });

  it('ignores late questions from the active turn after an interrupt without a turn ID', async () => {
    const { id, file, ask, send, alerts, shown } = await setup();
    await client.request(
      'hooks.event',
      hookEvent(
        'Interrupt',
        { session_id: 'thread', transcript_path: file },
        { agent: 'codex', sessionEnv: id },
      ),
    );
    await send('UserPromptSubmit', 'second');
    ask('late', [question], 't', new Date(Date.now() + 1).toISOString());
    ask('current', [{ title: 'Current?' }], 'second');
    daemon.sessions.codexPrompts.poll();
    await vi.waitFor(() => expect(alerts.length).toBeGreaterThan(0), waitTimeout);
    expect(alerts.map((a) => a.body)).toEqual(['Current?']);
    expect(shown().pendingQuestions?.map((q) => q.title)).toEqual(['Current?']);
  });

  it.each(
    ['skip', 'fold'].flatMap((action) => [
      { action, view: 'complete', screen: menu },
      { action, view: 'a clipped free-text editor', screen: clippedEditor },
      {
        action,
        view: 'clipped at the top',
        screen: { ...menu, lines: menu.lines.slice(3), highlighted: [1] },
      },
      {
        action,
        view: 'clipped at the bottom',
        screen: { ...menu, lines: menu.lines.slice(0, -2) },
      },
    ]),
  )(
    'sends a buffered $action when the first menu is $view and holds the draft through Enter',
    async ({ action, screen: visible }) => {
      const { id, terminal, ask, shown, send } = await setup();
      daemon.sessions.setInbox(id, null);
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
      const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const blocked = vi.spyOn(daemon.sessions.codexPrompts, 'blocksInput');
      const key = action === 'skip' ? '\x1d' : '\x1b[1;2C';
      const sent = daemon.sessions.deliverToAgent(id, 'queued comment', {
        label: { from: 'sessionhub', purpose: 'test' },
      });
      const inputs = () => write.mock.calls.map(([, data]) => data);
      await vi.waitFor(() => expect(inputs()).toEqual(['queued comment']), waitTimeout);
      screen.mockReturnValue('redrawing');
      ask('a', [visible === clippedEditor ? { title: question.title } : question]);
      daemon.sessions.codexPrompts.poll();
      await vi.waitFor(
        () => expect(blocked.mock.results.some((r) => r.value === true)).toBe(true),
        waitTimeout,
      );
      daemon.sessions.ownerTypes(terminal.id, '\x1b[200~draft');
      screen.mockReturnValue(visible);
      daemon.sessions.ownerTypes(terminal.id, '\x1d\x03');
      screen.mockReturnValue('redrawing');
      daemon.sessions.ownerTypes(terminal.id, '\x1b[201~' + key + 'private');
      expect(inputs()).toEqual(['queued comment']);
      screen.mockReturnValue(visible);
      daemon.sessions.codexPrompts.poll();
      await vi.waitFor(() => expect(inputs()).toEqual(['queued comment', key]), waitTimeout);
      expect(shown().pendingQuestions?.length ?? 0).toBe(action === 'skip' ? 0 : 1);
      screen.mockReturnValue(action === 'skip' ? null : collapsed);
      daemon.sessions.codexPrompts.poll();
      if (action === 'fold') {
        expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(true);
        screen.mockReturnValue(null);
        await send('Interrupt');
      }
      expect(await sent).toBe(true);
      await vi.waitFor(
        () => expect(inputs().slice(2).join('')).toBe('\r\x1b[200~draft\x1d\x03\x1b[201~private'),
        waitTimeout,
      );
    },
  );

  it.each(['redrawing', 'visible', 'permission'])(
    'interrupts a %s question and withdraws the queued message before releasing the draft',
    async (frame) => {
      const { id, terminal, ask, send } = await setup();
      daemon.sessions.setInbox(id, null);
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
      const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const inputs = () => write.mock.calls.map(([, data]) => data);
      const submitted = vi.fn();
      const sent = daemon.sessions.deliverToAgent(id, 'queued comment', {
        label: { from: 'sessionhub', purpose: 'test' },
        onSubmitted: submitted,
      });
      await vi.waitFor(() => expect(inputs()).toEqual(['queued comment']), waitTimeout);
      daemon.sessions.ownerTypes(terminal.id, 'private');
      screen.mockReturnValue(frame === 'visible' ? menu : 'redrawing');
      ask();
      daemon.sessions.codexPrompts.poll();
      if (frame === 'permission') await send('PermissionRequest');
      daemon.sessions.ownerTypes(terminal.id, frame === 'redrawing' ? '\x1d\x03 draft' : '\x03');
      await vi.waitFor(() => expect(inputs()).toEqual(['queued comment', '\x03']), waitTimeout);
      screen.mockReturnValue(menu);
      daemon.sessions.codexPrompts.poll();
      await send('Interrupt');
      screen.mockReturnValue(null);
      daemon.sessions.codexPrompts.poll();
      expect(await sent).toBe(false);
      expect(submitted).not.toHaveBeenCalled();
      await vi.waitFor(
        () =>
          expect(inputs().join('')).toBe(
            'queued comment\x03\x15private' + (frame === 'redrawing' ? ' draft' : ''),
          ),
        waitTimeout,
      );
      expect(daemon.sessions.takesMessage(id, 'review')).toBe(false);
    },
  );

  it('never sends a buffered skip to the main prompt after an ordinary redraw', async () => {
    const { id, terminal } = await setup();
    daemon.sessions.setInbox(id, null);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    const sent = daemon.sessions.deliverToAgent(id, 'queued comment', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1), waitTimeout);
    screen.mockReturnValue('redrawing');
    daemon.sessions.ownerTypes(terminal.id, '\x1d2draft');
    screen.mockReturnValue(null);
    daemon.sessions.codexPrompts.poll();
    expect(await sent).toBe(true);
    await vi.waitFor(
      () =>
        expect(write.mock.calls.map(([, data]) => data)).toEqual([
          'queued comment',
          '\r',
          '2draft',
        ]),
      waitTimeout,
    );
  });

  it.each(['a poll', 'Enter'])(
    'keeps Other selected when %s reads the question before the arrow key redraws',
    async (timing) => {
      const { terminal, ask, shown, choose, reply } = await setup();
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
      const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      daemon.sessions.ownerTypes(terminal.id, '\x1b[A');
      ask();
      if (timing === 'a poll') daemon.sessions.codexPrompts.poll();
      daemon.sessions.ownerTypes(terminal.id, '\r');
      await vi.waitFor(() => expect(write).toHaveBeenCalledWith(terminal.id, '\r'), waitTimeout);
      const current = shown().pendingQuestions![0]!;
      expect(current.status).toBe('terminal');
      expect(await choose(current.id)).toBe(false);
      screen.mockReturnValue({
        ...menu,
        lines: [menu.lines[0]!, '', '  Pick one', '', '  › ', menu.lines.at(-1)!],
        highlighted: [],
      });
      daemon.sessions.ownerTypes(terminal.id, 'custom answer');
      expect(shown().pendingQuestions?.[0]?.status).toBe('terminal');
      daemon.sessions.ownerTypes(terminal.id, '\r');
      await vi.waitFor(
        () => expect(shown().pendingQuestions?.[0]?.status).toBe('sending'),
        waitTimeout,
      );
      reply();
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions).toBeUndefined();
    },
  );

  it.each(['a skip', 'an interrupt'])(
    'does not carry an early arrow selection to the next question after %s',
    async (action) => {
      const { terminal, ask, send, shown } = await setup();
      vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
      const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
      vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const timestamp = new Date().toISOString();
      daemon.sessions.ownerTypes(terminal.id, '\x1b[A');
      if (action === 'a skip') daemon.sessions.ownerTypes(terminal.id, '\x1d');
      else await send('Interrupt');
      ask('a', [question], 't', timestamp);
      await send('UserPromptSubmit', 'second');
      ask('b', [question], 'second');
      screen.mockReturnValue(redrawn);
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions).toHaveLength(1);
      daemon.sessions.ownerTypes(terminal.id, '\r');
      await vi.waitFor(
        () => expect(shown().pendingQuestions?.[0]?.status).toBe('sending'),
        waitTimeout,
      );
    },
  );

  it('keeps the same question and alert while reading a replacement across polls', async () => {
    const { file, ask, reply, alerts, shown, choose } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    const timestamp = new Date().toISOString();
    ask('a', [question], 't', timestamp);
    daemon.sessions.codexPrompts.poll();
    await vi.waitFor(() => expect(alerts).toHaveLength(1), waitTimeout);
    const current = shown().pendingQuestions![0]!;
    expect(current.status).toBe('ready');
    renameSync(file, file + '.old');
    writeFileSync(file, 'x'.repeat(1_200_000) + '\n');
    ask('a', [question], 't', timestamp);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([{ ...current, status: 'terminal' }]);
    expect(await choose(current.id)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    for (let poll = 0; poll < 10; poll++) {
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions?.map((q) => q.id)).toEqual([current.id]);
    }
    expect(shown().pendingQuestions).toEqual([current]);
    reply();
    daemon.sessions.codexPrompts.poll();
    expect((await client.request('sessions.list', {}))[0]?.pendingQuestions).toBeUndefined();
    expect(alerts).toHaveLength(1);
  });

  it('rejects a stale choice when the replacement changes the options under the same ID', async () => {
    const { file, ask, shown, choose } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const current = shown().pendingQuestions![0]!;
    expect(current.status).toBe('ready');
    renameSync(file, file + '.old');
    ask('a', [{ ...question, options: ['B', 'A'] }]);
    expect(await choose(current.id)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(shown().pendingQuestions?.[0]?.status).toBe('terminal');
  });

  it.each(['same-size', 'growing'])(
    'rejects a stale click after a %s rewrite with an identical menu and suffix',
    async (size) => {
      const { terminal, file, ask, shown, choose } = await setup();
      vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
      vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
      const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const timestamp = new Date().toISOString();
      const rewrite = (group: string, modified: number) => {
        writeFileSync(file, '');
        ask(group, [question], 't', timestamp);
        appendFileSync(file, JSON.stringify({ padding: 'x'.repeat(300) }) + '\n');
        utimesSync(file, modified, modified);
      };
      rewrite('a', 1);
      daemon.sessions.codexPrompts.poll();
      const original = shown().pendingQuestions![0]!;
      expect(original.status).toBe('ready');
      rewrite('b', 2);
      if (size === 'growing') appendFileSync(file, '{"type":"event_msg"}\n');
      expect(await choose(original.id)).toBe(false);
      expect(write).not.toHaveBeenCalled();
      const replacement = shown().pendingQuestions![0]!;
      expect(replacement.id).not.toBe(original.id);
      expect(await choose(replacement.id)).toBe(true);
      expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '2');
    },
  );

  it('alerts once per group even when a poll sees an empty transcript before replay', async () => {
    const { ask, file, alerts, shown } = await setup();
    const timestamp = new Date().toISOString();
    const replay = () => ask('a', [question, question], 't', timestamp);
    replay();
    daemon.sessions.codexPrompts.poll();
    const original = shown().pendingQuestions!;
    expect(original).toHaveLength(2);
    const first = original[0]!.groupId;
    await vi.waitFor(() => expect(alerts).toHaveLength(1), waitTimeout);

    writeFileSync(file, '');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual(original);
    replay();
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual(original);

    ask('b');
    daemon.sessions.codexPrompts.poll();
    const second = shown().pendingQuestions![2]!.groupId;
    expect(second).not.toBe(first);
    const groups = () => alerts.map((alert) => alert.questionGroupId);
    await vi.waitFor(() => expect(groups()).toContain(second), waitTimeout);
    expect(groups()).toEqual([first, second]);
  });

  it.each([
    { title: question.title, options: ['B', 'A'] },
    { title: 'Pick another', options: question.options },
  ])('rejects a delayed click after polling a replacement menu %j', async (updated) => {
    const { terminal, file, ask, shown, choose } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    const timestamp = new Date().toISOString();
    ask('a', [question], 't', timestamp);
    daemon.sessions.codexPrompts.poll();
    const original = shown().pendingQuestions![0]!;
    expect(original.status).toBe('ready');

    renameSync(file, file + '.old');
    ask('a', [updated], 't', timestamp);
    screen.mockReturnValue({
      ...menu,
      lines: menu.lines.map((line) =>
        line
          .replace(question.title, updated.title)
          .replace('1. A', '1. ' + updated.options[0])
          .replace('2. B', '2. ' + updated.options[1]),
      ),
    });
    daemon.sessions.codexPrompts.poll();
    const replacement = shown().pendingQuestions![0]!;
    expect(replacement).toMatchObject({
      status: 'ready',
      groupId: original.groupId,
      ...updated,
    });
    expect(await choose(original.id, 0)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(await choose(replacement.id)).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '2');
  });

  it.each(['card', 'terminal'])(
    'rejects a second answer on a consumed menu until it redraws after a %s answer',
    async (source) => {
      const { terminal, ask, shown, choose, reply } = await setup();
      vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
      const history = new Scrollback();
      vi.spyOn(daemon.host, 'liveScreen').mockImplementation(() => history.liveScreen());
      vi.spyOn(daemon.host, 'outputEnd').mockImplementation(() => history.end);
      const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
      const draw =
        '\x1b[2;1H' +
        menu.lines
          .map((line, i) => (menu.highlighted.includes(i) ? '\x1b[7m' + line + '\x1b[0m' : line))
          .join('\r\n');
      const render = async (data: string) => {
        history.append(data);
        await history.latest();
        daemon.sessions.codexPrompts.poll();
      };
      ask();
      await render('\x1b[?1049h' + draw);
      if (source === 'card') {
        expect(await choose(shown().pendingQuestions![0]!.id)).toBe(true);
      } else {
        history.append(draw);
        daemon.sessions.ownerTypes(terminal.id, '2');
        await history.latest();
      }
      expect(shown().pendingQuestions![0]!.status).toBe('sending');
      reply();
      ask('b');
      daemon.sessions.codexPrompts.poll();
      const second = shown().pendingQuestions![0]!;
      expect(await choose(second.id)).toBe(false);
      expect(second.status).toBe('terminal');
      for (const data of [
        '\x07',
        '\x1b]0;Working\x07',
        '\x1b[HWorking',
        '\x1b[4;80H   ',
        '\x1b[?2026h' + draw,
      ]) {
        await render(data);
        expect(shown().pendingQuestions![0]!.status).toBe('terminal');
        expect(await choose(second.id)).toBe(false);
      }
      expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '2');
      await render('\x1b[?2026l');
      expect(await choose(second.id, 0)).toBe(true);
      expect(write).toHaveBeenLastCalledWith(terminal.id, '1');
    },
  );

  it('keeps a rapid answer to an unrecorded folded queue out of the main draft', async () => {
    const { id, terminal, ask, reply, shown } = await setup();
    daemon.sessions.setInbox(id, null);
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '2');
    expect(shown().pendingQuestions?.[0]?.status).toBe('sending');
    screen.mockReturnValue({ ...collapsed, printed: [0, 20] });
    daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D');
    screen.mockReturnValue('redrawing');
    daemon.sessions.ownerTypes(terminal.id, '2');
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['2', '\x1b[1;2D', '2']);

    reply();
    ask('b');
    reply('b');
    screen.mockReturnValue(null);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toBeUndefined();
    expect(daemon.sessions.takesMessage(id, 'review')).toBe(true);
    daemon.sessions.ownerTypes(terminal.id, 'private draft');
    expect(daemon.sessions.takesMessage(id, 'review')).toBe(false);
  });

  it('keeps the folded question count when navigating and skipping before the record arrives', async () => {
    const { terminal, ask, shown } = await setup();
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue({
      ...collapsed,
      lines: collapsed.lines.map((s, i) => (i === 1 ? '  ? 2 questions' : s)),
    });
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    const timestamp = new Date().toISOString();
    daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D');
    screen.mockReturnValue('redrawing');
    daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D\x1d');
    ask('a', [question, { title: 'What next?' }], 't', timestamp);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toMatchObject([{ title: question.title }]);
  });

  it('recognizes a real skip after a paste ends in the permission dialog', async () => {
    const { terminal, ask, send, shown } = await setup();
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '\x1b[200~draft');
    await send('PermissionRequest');
    screen.mockReturnValue(null);
    daemon.sessions.ownerTypes(terminal.id, '\x1d\x1b[201~1');
    await send('PostToolUse');
    screen.mockReturnValue(redrawn);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toHaveLength(1);
    daemon.sessions.ownerTypes(terminal.id, '\x1d');
    expect(shown().pendingQuestions).toBeUndefined();
  });

  it('finishes the free-text paste when its last chunk goes through a permission dialog', async () => {
    const { terminal, ask, send, shown } = await setup();
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const editor = { ...clippedEditor, printed: [0, 20, 20] };
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(editor);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [{ title: 'Pick one' }]);
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '\x1b[200~draft');
    await send('PermissionRequest');
    screen.mockReturnValue(null);
    daemon.sessions.ownerTypes(terminal.id, '\x1b[201~1');
    await send('PostToolUse');
    screen.mockReturnValue(editor);
    daemon.sessions.ownerTypes(terminal.id, '\r');
    await vi.waitFor(
      () => expect(shown().pendingQuestions?.[0]?.status).toBe('sending'),
      waitTimeout,
    );
  });

  it('can clear the main draft when a permission dialog receives the end of its paste', async () => {
    const { id, terminal, send } = await setup();
    daemon.sessions.setInbox(id, null);
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
    vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    daemon.sessions.ownerTypes(terminal.id, '\x1b[200~private');
    await send('PermissionRequest');
    daemon.sessions.ownerTypes(terminal.id, '\x1b[201~1');
    await send('PostToolUse');
    expect(daemon.sessions.takesMessage(id, 'review')).toBe(false);
    daemon.sessions.ownerTypes(terminal.id, '\x15');
    expect(daemon.sessions.takesMessage(id, 'review')).toBe(true);
  });

  it('keeps a private paste together when a permission dialog opens before the paste ends', async () => {
    const { id, terminal, send } = await setup();
    daemon.sessions.setInbox(id, null);
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    const keys = () => write.mock.calls.map(([, key]) => key);
    const sent = daemon.sessions.deliverToAgent(id, 'queued comment', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    await vi.waitFor(() => expect(keys()).toEqual(['queued comment']), waitTimeout);
    daemon.sessions.ownerTypes(terminal.id, '\x1b[200~private');
    await send('PermissionRequest');
    daemon.sessions.ownerTypes(terminal.id, ' draft\x03\x1b[201~1');
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2), waitTimeout);
    expect(keys()).toEqual(['queued comment', '1']);
    await send('PostToolUse');
    expect(await sent).toBe(true);
    await vi.waitFor(
      () => expect(keys().slice(2).join('')).toBe('\r\x1b[200~private draft\x03\x1b[201~'),
      waitTimeout,
    );
  });

  it('waits for a paste started in a permission dialog before sending the queued Enter', async () => {
    const { id, terminal, send } = await setup();
    daemon.sessions.setInbox(id, null);
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    const keys = () => write.mock.calls.map(([, key]) => key);
    const sent = daemon.sessions.deliverToAgent(id, 'queued comment', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    await vi.waitFor(() => expect(keys()).toEqual(['queued comment']), waitTimeout);
    await send('PermissionRequest');
    daemon.sessions.ownerTypes(terminal.id, '\x1b[200~text');
    await send('PostToolUse');
    expect(daemon.sessions.codexPrompts.blocksInput(id)).toBe(true);
    daemon.sessions.ownerTypes(terminal.id, '\x03\x1b[201~');
    daemon.sessions.codexPrompts.poll();
    expect(await sent).toBe(true);
    expect(keys()).toEqual(['queued comment', '\x1b[200~text', '\x03\x1b[201~', '\r']);
  });

  it('keeps an approval digit out of the unchanged question menu after a permission hook', async () => {
    const { terminal, ask, send, shown, choose } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask();
    daemon.sessions.codexPrompts.poll();
    const original = shown().pendingQuestions![0]!;
    expect(original.status).toBe('ready');
    await send('PermissionRequest');
    expect(shown().attentionKind).toBe('permission');
    daemon.sessions.ownerTypes(terminal.id, '1');
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '1');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([{ ...original, status: 'terminal' }]);
    await send('PostToolUse');
    daemon.sessions.codexPrompts.poll();
    expect(await choose(original.id)).toBe(false);
    screen.mockReturnValue(redrawn);
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([original]);
    expect(await choose(original.id)).toBe(true);
    expect(write).toHaveBeenLastCalledWith(terminal.id, '2');
  });

  it('keeps the last question selected when Shift+Left has no next question', async () => {
    const { terminal, ask, shown, choose } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(secondMenu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    ask('a', [{ title: 'First?' }, question]);
    daemon.sessions.codexPrompts.poll();
    daemon.sessions.ownerTypes(terminal.id, '\x1b[1;2D');
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions?.map((q) => q.status)).toEqual(['terminal', 'ready']);
    expect(await choose(shown().pendingQuestions![1]!.id)).toBe(true);
    expect(write.mock.calls.map(([, key]) => key)).toEqual(['\x1b[1;2D', '2']);
  });

  it('routes Shift+Right back to the first question after approval while a queued draft waits', async () => {
    const { id, terminal, ask, send, shown, reply } = await setup();
    daemon.sessions.setInbox(id, null);
    vi.spyOn(daemon.host, 'outputEnd').mockReturnValue(10);
    const screen = vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(null);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    const keys = () => write.mock.calls.map(([, key]) => key);
    const sent = daemon.sessions.deliverToAgent(id, 'queued comment', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    await vi.waitFor(() => expect(keys()).toEqual(['queued comment']), waitTimeout);
    const owner = (key: string) => daemon.sessions.ownerTypes(terminal.id, key);
    owner('private draft');
    await send('PermissionRequest');
    owner('1');
    screen.mockReturnValue({ ...secondMenu, printed: redrawn.printed });
    ask('a', [{ ...question, title: 'First?' }, question]);
    await send('PostToolUse');
    daemon.sessions.codexPrompts.poll();
    owner('\x1b[1;2C');
    screen.mockReturnValue('redrawing');
    owner('2');
    expect(keys()).toEqual(['queued comment', '1', '\x1b[1;2C', '2']);
    expect(shown().pendingQuestions?.map((q) => q.status)).toEqual(['sending', 'terminal']);
    screen.mockReturnValue(redrawn);
    owner('\x1d');
    reply();
    screen.mockReturnValue(null);
    daemon.sessions.codexPrompts.poll();
    expect(await sent).toBe(true);
    await vi.waitFor(
      () =>
        expect(keys()).toEqual([
          'queued comment',
          '1',
          '\x1b[1;2C',
          '2',
          '\x1d',
          '\r',
          'private draft',
        ]),
      waitTimeout,
    );
    expect(shown().pendingQuestions).toBeUndefined();
  });

  it('keeps the card visible and disables choices while the transcript stays empty', async () => {
    const { terminal, ask, file, shown, choose, alerts } = await setup();
    vi.spyOn(daemon.host, 'foreground').mockReturnValue('codex');
    vi.spyOn(daemon.host, 'liveScreen').mockReturnValue(menu);
    const write = vi.spyOn(daemon.host, 'write').mockImplementation(() => {});
    const timestamp = new Date().toISOString();
    const replay = () => ask('a', [question], 't', timestamp);
    replay();
    daemon.sessions.codexPrompts.poll();
    const original = shown().pendingQuestions![0]!;
    expect(original.status).toBe('ready');
    await vi.waitFor(() => expect(alerts).toHaveLength(1), waitTimeout);

    writeFileSync(file, '');
    for (let poll = 0; poll < 2; poll++) {
      daemon.sessions.codexPrompts.poll();
      expect(shown().pendingQuestions).toEqual([{ ...original, status: 'terminal' }]);
      expect(await choose(original.id)).toBe(false);
    }
    expect(write).not.toHaveBeenCalled();
    replay();
    daemon.sessions.codexPrompts.poll();
    expect(shown().pendingQuestions).toEqual([original]);
    expect(await choose(original.id)).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith(terminal.id, '2');
    expect(alerts).toHaveLength(1);
  });
});
