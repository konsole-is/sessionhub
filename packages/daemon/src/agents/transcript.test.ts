import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { waitingFifo } from '../../test/helpers.ts';
import { transcriptEntries } from './transcript.ts';

describe('transcriptEntries', () => {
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
