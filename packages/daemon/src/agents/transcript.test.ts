import type * as NodeFs from 'node:fs';
import { mkdtempSync, readSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { waitingFifo } from '../../test/helpers.ts';
import { codexReviewsItself, transcriptEntries } from './transcript.ts';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>();
  return { ...fs, readSync: vi.fn(fs.readSync) };
});

describe('codexReviewsItself', () => {
  const fileWith = (text: string) => {
    const file = join(mkdtempSync(join(tmpdir(), 'rollout-')), 'session.jsonl');
    writeFileSync(file, text);
    return file;
  };
  const context = (turn: string, reviewer = 'auto_review') =>
    JSON.stringify({
      type: 'turn_context',
      payload: { turn_id: turn, approvals_reviewer: reviewer },
    });

  it('stops reading once the latest setting is found near the end of a large transcript', () => {
    const file = fileWith('{"type":"message"}\n'.repeat(100_000) + context('new'));
    vi.mocked(readSync).mockClear();
    expect(codexReviewsItself(file)).toBe(true);
    const bytes = vi.mocked(readSync).mock.results.reduce((n, r) => n + Number(r.value), 0);
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(128 * 1024);
  });

  it('uses the newest matching turn across large records, malformed text and other turns', () => {
    const turn = 'Þ'.repeat(140_000);
    const file = fileWith(
      [
        context('a'),
        context(turn),
        context('a', 'user'),
        'x'.repeat(300_000),
        context('b'),
        '{"type":"turn_context"',
      ].join('\r\n'),
    );
    expect(codexReviewsItself(file, turn)).toBe(true);
    expect(codexReviewsItself(file, 'a')).toBe(false);
    expect(codexReviewsItself(file)).toBe(true);
    expect(codexReviewsItself(file, 'missing')).toBe(false);
  });

  it('ignores a record that starts outside the search window', () => {
    const file = fileWith(context('old') + '\n' + 'x'.repeat(16_000_000));
    expect(codexReviewsItself(file, 'old')).toBe(false);
  });

  it('returns false for a missing transcript', () => {
    expect(codexReviewsItself(join(fileWith(''), 'missing'))).toBe(false);
  });

  it('does not open a FIFO to look for turn settings', async () => {
    const { fifo, opened } = waitingFifo();
    expect(codexReviewsItself(fifo)).toBe(false);
    expect(await opened()).toBe(false);
  });
});

describe('transcriptEntries', () => {
  it.each(['running', 'partial'])('ignores Gemini progress before a %s answer', (state) => {
    const file = join(mkdtempSync(join(tmpdir(), 'transcript-')), 'session.jsonl');
    const progress = {
      created_at: '2026-12-13T10:01:00Z',
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: 'Checking https://example.org/preview',
    };
    const pending = JSON.stringify({
      ...progress,
      status: 'RUNNING',
      content: 'Preparing the report',
    });
    writeFileSync(
      file,
      JSON.stringify(progress) + '\n' + (state === 'partial' ? pending.slice(0, 5) : pending),
    );
    expect(transcriptEntries(file, undefined, 'gemini', 'reply')).toEqual([]);
  });

  it.each(['codex', 'gemini'])('keeps only replies after the last %s tool for Stop', (agent) => {
    const file = join(mkdtempSync(join(tmpdir(), 'transcript-')), 'session.jsonl');
    const timestamp = '2026-12-13T10:01:00Z';
    const reply = (message: string) =>
      agent === 'codex'
        ? { timestamp, type: 'event_msg', payload: { type: 'agent_message', message } }
        : {
            created_at: timestamp,
            source: 'MODEL',
            type: 'PLANNER_RESPONSE',
            status: 'DONE',
            content: message,
          };
    const tool =
      agent === 'codex'
        ? {
            timestamp,
            type: 'response_item',
            payload: { type: 'function_call_output', output: 'ok' },
          }
        : { created_at: timestamp, type: 'TOOL_RESULT', content: 'ok' };
    const messages = [reply('Checking'), tool, reply('Ready')];
    writeFileSync(file, messages.map((message) => JSON.stringify(message)).join('\n'));
    expect(transcriptEntries(file, undefined, agent, 'reply').map((entry) => entry.text)).toEqual([
      'Ready',
    ]);
    expect(transcriptEntries(file, undefined, agent).map((entry) => entry.text)).toEqual([
      'Checking',
      'Ready',
    ]);
  });

  it('reads a Codex rollout once across duplicate records and an incomplete tail', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'rollout-')), 'session.jsonl');
    const timestamp = '2026-12-13T10:01:00Z';
    const prompt = JSON.stringify({
      timestamp,
      type: 'event_msg',
      payload: { type: 'user_message', message: 'Hello' },
    });
    const answer = JSON.stringify({
      timestamp,
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        phase: 'final_answer',
        content: [{ type: 'output_text', text: 'Hi' }],
      },
    });
    writeFileSync(file, [prompt, answer, prompt, answer, '{"type":'].join('\n'));
    expect(transcriptEntries(file, undefined, 'codex').map((entry) => entry.text)).toEqual([
      'Hello',
      'Hi',
    ]);
    expect(transcriptEntries(file)).toEqual([]);
  });

  it('does not open a transcript path that is a FIFO', async () => {
    const { fifo, opened } = waitingFifo();
    expect(transcriptEntries(fifo)).toEqual([]);
    expect(await opened()).toBe(false);
  });

  it('lists a message of another process without its introduction, and no other meta entry', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'transcript-')), 'a.jsonl');
    const entry = (content: string, origin?: { kind: string }) =>
      JSON.stringify({ type: 'user', isMeta: true, origin, message: { role: 'user', content } });
    const sent = 'Another Claude session sent a message:\n[sessionhub comment 4 · a.go]\nFix it';
    writeFileSync(file, [entry('a caveat'), entry(sent, { kind: 'peer' })].join('\n'));
    expect(transcriptEntries(file).map(({ text }) => text)).toEqual([
      '[sessionhub comment 4 · a.go]\nFix it',
    ]);
  });
});
