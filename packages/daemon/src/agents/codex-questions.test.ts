import { appendFileSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CodexQuestions } from './codex-questions.ts';

const launch = Date.parse('2026-12-30T12:00:00Z');
const agent = {
  type: 'AgentMessage',
  id: 'call_x',
  delivery: 'async',
  questions: [{ title: 'Where?', options: ['Reykjavík', 'Paris'] }, { title: 'When?' }],
};
const first = '["request_user_input_async","call_x",0]';
const second = '["request_user_input_async","call_x",1]';
const other = '["request_user_input_async","call_y",0]';
const next = event({ ...agent, id: 'call_y', questions: [{ title: 'Where?' }] }, 'b');

function event(item: unknown, turn = 'a', thread = 'main', at = launch) {
  return (
    JSON.stringify({
      timestamp: new Date(at).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        thread_id: thread,
        turn_id: turn,
        item,
        completed_at_ms: at,
      },
    }) + '\n'
  );
}

function reply(...ids: string[]) {
  const answers = ids.map((questionItemId) => ({
    questionItemId,
    question: 'Where?',
    answer: 'Paris',
  }));
  const text = `<send_user_message_question_reply>\n${JSON.stringify(answers)}\n</send_user_message_question_reply>`;
  return { type: 'UserMessage', content: [{ type: 'text', text }] };
}

describe('CodexQuestions', () => {
  let file: string;
  let questions: CodexQuestions;
  const ids = () => questions.pending.map((q) => q.id);

  beforeEach(() => {
    file = join(mkdtempSync(join(tmpdir(), 'rollout-')), 'session.jsonl');
    questions = new CodexQuestions(file, 'main', launch);
  });

  it('waits for the newline and preserves split UTF-8 choices and batch order', () => {
    const bytes = Buffer.from(event(agent));
    const split = bytes.indexOf('í') + 1;
    writeFileSync(file, bytes.subarray(0, split));
    questions.read();
    expect(ids()).toEqual([]);
    expect(questions.caughtUp).toBe(false);
    appendFileSync(file, bytes.subarray(split, -1));
    questions.read();
    expect(ids()).toEqual([]);
    expect(questions.caughtUp).toBe(false);
    appendFileSync(file, '\n');
    questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(questions.pending.map((q) => q.title)).toEqual(['Where?', 'When?']);
    expect(ids()).toEqual([first, second]);
    expect(questions.pending[0]).toMatchObject({
      at: launch,
      turnId: 'a',
      groupId: 'call_x',
      options: ['Reykjavík', 'Paris'],
    });
    expect(questions.pending[1]?.options).toEqual([]);
  });

  it('matches later replies by call and index across equal titles and replays', () => {
    writeFileSync(file, event(agent) + next + event(agent));
    questions.read();
    expect(questions.pending.map((q) => q.title)).toEqual(['Where?', 'When?', 'Where?']);
    expect(ids()).toEqual([first, second, other]);
    appendFileSync(file, event(reply(first), 'c') + event(agent));
    questions.read();
    expect(ids()).toEqual([second, other]);
    appendFileSync(file, event(reply(second, other), 'd') + next);
    questions.read();
    expect(ids()).toEqual([]);
  });

  it('keeps the original index of a free-text question after a malformed choice', () => {
    const questionsInCall = [
      { title: 'Invalid', options: [42] },
      { title: 'When?', options: null },
    ];
    writeFileSync(file, event({ ...agent, questions: questionsInCall }));
    questions.read();
    expect(ids()).toEqual([second]);
    expect(questions.pending[0]?.options).toEqual([]);
    appendFileSync(file, event(reply(second)));
    questions.read();
    expect(ids()).toEqual([]);
  });

  it('ignores history, other threads and records that only look like questions or replies', () => {
    const answer = reply(first);
    const quote = 'Example: ' + answer.content[0]!.text;
    writeFileSync(
      file,
      [
        'null\nmalformed\n',
        event({ ...agent, id: 'old' }, 'a', 'main', launch - 1),
        event({ ...agent, id: 'sub' }, 'a', 'child'),
        event({ ...agent, id: 'wrong', delivery: 'steer' }),
        event({ ...agent, id: 'tool', type: 'Tool' }),
        event({ ...agent, id: 'bad', questions: [null, {}, { title: '   ' }] }),
        event({ ...agent, id: 'start' }).replace('item_completed', 'item_started'),
        event({ ...agent, id: 'response' }).replace('event_msg', 'response_item'),
        event(agent),
        event(answer, 'b', 'child'),
        event({ ...answer, type: 'AgentMessage' }),
        event({ ...answer, content: [{ type: 'text', text: quote }] }),
        event(reply('["wrong","call_x",0]')),
        event({
          ...answer,
          content: [
            {
              type: 'text',
              text: '<send_user_message_question_reply>bad</send_user_message_question_reply>',
            },
          ],
        }),
        event(reply(second)),
      ].join(''),
    );
    questions.read();
    expect(ids()).toEqual([first]);
  });

  it('retires only the interrupted turn, including items that arrive late', () => {
    writeFileSync(file, event(agent) + next);
    questions.read();
    questions.interrupt('a');
    expect(ids()).toEqual([other]);
    appendFileSync(file, event({ ...agent, id: 'late' }) + event(agent));
    questions.read();
    expect(ids()).toEqual([other]);
    questions.interrupt();
    appendFileSync(file, next);
    questions.read();
    expect(ids()).toEqual([]);
  });

  it('starts near the end of a long history and follows large live appends in order', () => {
    const old = event(agent, 'a', 'main', launch - 1);
    writeFileSync(file, old.repeat(12_000) + event(agent));
    questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([first, second]);
    appendFileSync(file, 'x'.repeat(3_000_000) + '\n' + next + event(reply(first)));
    questions.read();
    expect(questions.caughtUp).toBe(false);
    expect(ids()).toEqual([first, second]);
    for (let i = 0; i < 50 && !questions.caughtUp; i++) questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([second, other]);
  });

  it('keeps the first live question even when a new reader needs several reads to catch up', () => {
    writeFileSync(file, event(agent) + event({ type: 'Tool' }).repeat(15_000) + next);
    questions.read();
    expect(questions.caughtUp).toBe(false);
    expect(ids()).not.toContain(other);
    for (let i = 0; i < 100 && !questions.caughtUp; i++) questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([first, second, other]);
  });

  it('waits for a readable file and drops stale questions and fragments after replacement', () => {
    questions.read();
    expect(questions.caughtUp).toBe(false);
    writeFileSync(file, event(agent) + event(reply(first)) + '{"timestamp":');
    questions.read();
    expect(ids()).toEqual([second]);
    renameSync(file, file + '.old');
    questions.read();
    expect(questions.caughtUp).toBe(false);
    writeFileSync(file, next);
    questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([other]);
    writeFileSync(file, '');
    questions.read();
    expect(ids()).toEqual([]);
    expect(questions.caughtUp).toBe(false);
    expect(questions.visible.map((q) => q.id)).toEqual([other]);
    questions.interrupt('b');
    expect(questions.visible).toEqual([]);
    questions.read();
    expect(questions.caughtUp).toBe(true);
  });

  it('discards stale choices if the same file is rewritten past the old offset', () => {
    writeFileSync(file, event(agent));
    questions.read();
    expect(ids()).toEqual([first, second]);
    writeFileSync(file, next + event({ type: 'Tool' }));
    questions.read();
    expect(ids()).toEqual([other]);
  });

  it('rechecks a partially answered group when a rewrite preserves the old suffix and adds a record', () => {
    const tail = event(reply(first)) + event({ type: 'Tool', text: 'x'.repeat(300) });
    const original = next + event(agent) + tail;
    writeFileSync(file, original);
    questions.read();
    expect(ids()).toEqual([other, second]);
    writeFileSync(file, original.replace('When?', 'What?') + event({ type: 'Tool' }));
    questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([other, second]);
    expect(questions.pending.map((q) => q.title)).toEqual(['Where?', 'What?']);
  });

  it('drops a question joined to the preceding line even when its own bytes stay unchanged', () => {
    const original = '{}\n' + event(agent) + event({ type: 'Tool', text: 'x'.repeat(300) });
    writeFileSync(file, original);
    questions.read();
    expect(ids()).toEqual([first, second]);
    writeFileSync(file, original.replace('\n', ' ') + next);
    questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([other]);
  });

  it('drops unread questions through an unscoped interrupt and accepts later turns', () => {
    writeFileSync(file, event(agent).slice(0, -1));
    questions.read();
    expect(questions.caughtUp).toBe(false);
    questions.interrupt(undefined, launch + 1);
    appendFileSync(
      file,
      '\n' +
        event(
          { ...agent, id: 'call_y', questions: [{ title: 'Where?' }] },
          'b',
          'main',
          launch + 2,
        ),
    );
    questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([other]);
  });

  it('keeps a later turn already read when an interrupt has only a timestamp', () => {
    const later = event(
      { ...agent, id: 'call_y', questions: [{ title: 'Where?' }] },
      'b',
      'main',
      launch + 2,
    );
    writeFileSync(file, event(agent) + later);
    questions.read();
    questions.interrupt(undefined, launch + 1);
    expect(ids()).toEqual([other]);
  });

  it('rebuilds only unanswered items when a replacement repeats a group without its replies', () => {
    writeFileSync(file, event(agent) + next + event(reply(first, other)));
    questions.read();
    expect(ids()).toEqual([second]);
    renameSync(file, file + '.old');
    writeFileSync(file, event(agent) + next + event(agent));
    questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([second]);
    appendFileSync(file, event(reply(second)));
    questions.read();
    expect(ids()).toEqual([]);
    writeFileSync(file, event(agent) + next);
    questions.read();
    expect(ids()).toEqual([]);
  });

  it('keeps an unanswered group when a rewrite changes the bytes at the old offset', () => {
    writeFileSync(file, event(agent) + next);
    questions.read();
    questions.interrupt('b');
    writeFileSync(file, event({ type: 'Tool' }) + event(agent) + next);
    questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([first, second]);
  });

  it('keeps only the unanswered sibling when a skip lands during a replay gap', () => {
    writeFileSync(file, event(agent));
    questions.read();
    writeFileSync(file, '');
    questions.read();
    expect(questions.caughtUp).toBe(false);
    questions.resolve(first);
    expect(questions.visible.map((q) => q.id)).toEqual([second]);
    appendFileSync(file, event(agent));
    questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([second]);
  });

  it('applies replies and interrupts to the visible questions during a partial reread', () => {
    writeFileSync(file, event(agent) + next);
    questions.read();
    renameSync(file, file + '.old');
    writeFileSync(file, event(reply(first)) + event(agent).slice(0, -1));
    questions.read();
    expect(questions.caughtUp).toBe(false);
    expect(questions.visible.map((q) => q.id)).toEqual([second, other]);
    questions.interrupt('b');
    expect(questions.visible.map((q) => q.id)).toEqual([second]);
    appendFileSync(file, '\n' + next);
    questions.read();
    expect(questions.caughtUp).toBe(true);
    expect(ids()).toEqual([second]);
  });
});
