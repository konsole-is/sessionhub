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
});
