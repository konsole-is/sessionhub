import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';
import { shellQuote } from '@sessionhub/protocol/node';
import { slashed } from '../../../../test/platform.ts';
import { watchGeminiExit } from './gemini-exit.ts';

it('gives the Gemini shell an absolute marker path for a relative runtime folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gemini exit-'));
  const exit = watchGeminiExit(relative(process.cwd(), dir), 'client', () => {});
  try {
    expect(exit.suffix).toContain(shellQuote(slashed(join(dir, 'client.agy'))));
  } finally {
    exit.close();
  }
});
