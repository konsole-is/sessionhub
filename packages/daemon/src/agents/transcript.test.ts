import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { waitingFifo } from '../../test/helpers.ts';
import { transcriptEntries } from './transcript.ts';

describe('transcriptEntries', () => {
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
