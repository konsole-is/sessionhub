import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { windowsLacks } from '../../../test/platform.ts';
import type { HookEventParams } from '@sessionhub/protocol';
import { appendToSpool, drainSpool, SPOOL_LIMIT_BYTES } from './spool.ts';

const event = (at: number, agent = 'claude'): HookEventParams => ({
  agent,
  event: 'Stop',
  payload: { session_id: 'a' },
  sessionEnv: null,
  configDir: null,
  ancestors: [],
  at,
});

const spoolFile = () =>
  join(mkdtempSync(join(tmpdir(), 'sessionhub-spool-')), 'sessionhub', 'spool.jsonl');

const drain = (file: string, handle: (event: HookEventParams) => void = () => {}) => {
  const seen: number[] = [];
  drainSpool(file, (item) => {
    seen.push(item.at);
    handle(item);
  });
  return seen;
};

describe('spool', () => {
  it('passes spooled events oldest first and empties the spool', () => {
    const file = spoolFile();
    appendToSpool(file, event(2));
    appendToSpool(file, event(1));
    expect(drain(file)).toEqual([1, 2]);
    expect(existsSync(file)).toBe(false);
    expect(drain(file)).toEqual([]);
  });

  it('skips lines that are not events and events that the handler throws on', () => {
    const file = spoolFile();
    appendToSpool(file, event(1, 'codex'));
    const badAncestors = JSON.stringify({ ...event(2), ancestors: ['1'] });
    writeFileSync(file, `7\nnull\n{"agent":"claude"}\n${badAncestors}\n{"cut short\n`, {
      flag: 'a',
    });
    appendToSpool(file, event(3));
    const seen = drain(file, (item) => {
      if (item.agent !== 'claude') throw new Error('no adapter');
    });
    expect(seen).toEqual([1, 3]);
    expect(existsSync(`${file}.reading`)).toBe(false);
  });

  it('sets aside the events of an interrupted drain instead of reading them again', () => {
    const file = spoolFile();
    appendToSpool(file, event(1));
    writeFileSync(`${file}.reading`, JSON.stringify(event(0)) + '\n');
    expect(drain(file)).toEqual([1]);
    expect(existsSync(`${file}.reading`)).toBe(false);
    expect(readFileSync(`${file}.bad`, 'utf8')).toContain('"at":0');

    writeFileSync(`${file}.reading`, JSON.stringify(event(5)) + '\n');
    drain(file);
    expect(readFileSync(`${file}.bad`, 'utf8')).toContain('"at":0');
    expect(readFileSync(`${file}.bad`, 'utf8')).toContain('"at":5');
  });

  it.skipIf(windowsLacks('file modes'))('keeps the spool private to the owner', () => {
    const file = spoolFile();
    appendToSpool(file, event(1));
    expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('drops new events once the spool reaches its size limit', () => {
    const file = spoolFile();
    appendToSpool(file, event(1));
    writeFileSync(file, ' '.repeat(SPOOL_LIMIT_BYTES - 10), { flag: 'a' });
    const size = statSync(file).size;
    appendToSpool(file, event(2));
    expect(statSync(file).size).toBe(size);
    expect(readFileSync(file, 'utf8')).not.toContain('"at":2');
  });

  it('logs how many events the full spool dropped at the next drain', () => {
    const file = spoolFile();
    appendToSpool(file, event(1));
    writeFileSync(file, ' '.repeat(SPOOL_LIMIT_BYTES), { flag: 'a' });
    appendToSpool(file, event(2));
    appendToSpool(file, event(3));
    const log = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      drain(file);
      expect(log).toHaveBeenCalledWith('the full spool dropped 2 hook events\n');
    } finally {
      log.mockRestore();
    }
    expect(existsSync(`${file}.dropped`)).toBe(false);
  });

  it('logs the count that a daemon left behind while it read the counter', () => {
    const file = spoolFile();
    appendToSpool(file, event(1));
    writeFileSync(`${file}.dropped.reading`, '1\n1\n1\n');
    writeFileSync(`${file}.dropped`, '1\n1\n');
    const log = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      drain(file);
      expect(log).toHaveBeenCalledWith('the full spool dropped 3 hook events\n');
      expect(log).toHaveBeenCalledWith('the full spool dropped 2 hook events\n');
    } finally {
      log.mockRestore();
    }
    expect(existsSync(`${file}.dropped.reading`)).toBe(false);
  });
});
