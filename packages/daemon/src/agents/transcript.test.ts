import { describe, expect, it } from 'vitest';
import { waitingFifo } from '../../test/helpers.ts';
import { transcriptEntries } from './transcript.ts';

describe('transcriptEntries', () => {
  it('does not open a transcript path that is a FIFO', async () => {
    const { fifo, opened } = waitingFifo();
    expect(transcriptEntries(fifo)).toEqual([]);
    expect(await opened()).toBe(false);
  });
});
