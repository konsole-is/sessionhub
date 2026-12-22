// Run with node scripts/session-benchmark.ts on each revision, on the same machine.
// Memory columns cover this Node process. Electron, agents and child processes are separate.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { codexReviewsItself } from '../packages/daemon/src/agents/transcript.ts';
import { ChangesService } from '../packages/daemon/src/changes/changes-service.ts';
import { Scrollback } from '../packages/daemon/src/pty/scrollback.ts';
import { memoryStore, sessionRecord } from '../packages/daemon/test/helpers.ts';

function memory() {
  const { rss, heapUsed, arrayBuffers } = process.memoryUsage();
  const mib = (bytes: number) => Math.round(bytes / 104857.6) / 10;
  let pssMiB: number | undefined;
  if (process.platform === 'linux') {
    try {
      const match = readFileSync('/proc/self/smaps_rollup', 'utf8').match(/^Pss:\s+(\d+)/m);
      if (match) pssMiB = mib(Number(match[1]) * 1024);
    } catch {
      // Some containers hide smaps even for the current process.
    }
  }
  return { rssMiB: mib(rss), pssMiB, heapMiB: mib(heapUsed), buffersMiB: mib(arrayBuffers) };
}

const children = channel('child_process');
async function measure(name: string, run: () => Promise<Record<string, number>>) {
  let processes = 0;
  const count = () => {
    processes++;
  };
  children.subscribe(count);
  const start = performance.now();
  try {
    const result = await run();
    console.log(
      JSON.stringify({
        name,
        ms: Math.round((performance.now() - start) * 10) / 10,
        processes,
        ...result,
        ...memory(),
      }),
    );
  } finally {
    children.unsubscribe(count);
  }
}

async function transcript(dir: string) {
  const file = join(dir, 'session.jsonl');
  const context = JSON.stringify({
    type: 'turn_context',
    payload: { approvals_reviewer: 'auto_review' },
  });
  writeFileSync(
    file,
    ('{"type":"message","value":"' + 'x'.repeat(960) + '"}\n').repeat(16_000) + context,
  );
  await measure('recent permission setting', async () => {
    for (let i = 0; i < 5; i++) assert.equal(codexReviewsItself(file), true);
    return { lookups: 5 };
  });
}

async function changes(dir: string) {
  for (const key of Object.keys(process.env)) if (/^git_/i.test(key)) delete process.env[key];
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_CONFIG_GLOBAL = devNull;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  const files = Array.from({ length: 200 }, (_, i) => join(dir, 'edit-' + i + '.txt'));
  for (const path of files) writeFileSync(path, 'before\n');
  git('add', '.');
  git(
    '-c',
    'user.name=Benchmark',
    '-c',
    'user.email=benchmark@example.invalid',
    'commit',
    '-qm',
    'Initial files',
  );
  git('switch', '-qc', 'feature');
  for (const path of files) writeFileSync(path, 'after\n'.repeat(1000));
  const store = memoryStore();
  try {
    const session = sessionRecord({ cwd: dir });
    store.insertSession(session);
    const service = new ChangesService(store, () => false);
    // A daemon without the summary option returns its complete view on the same fixture.
    const view: (record: typeof session, mode: 'summary') => ReturnType<ChangesService['view']> =
      service.view.bind(service);
    const read = async () => {
      const result = await view(session, 'summary');
      const count = result.workspaces[0]?.diff.length;
      assert.equal(count, files.length);
      return { files: count, replyBytes: Buffer.byteLength(JSON.stringify(result)) };
    };
    await measure('first file list', read);
    await measure('reopen file list', read);
    writeFileSync(files[0]!, 'edited again\n'.repeat(1000));
    await measure('edit one file', read);
  } finally {
    store.db.close();
  }
}

async function terminals() {
  type History = Scrollback & {
    pagedReplay?(): Promise<{ pages: Iterable<string> }>;
    compressOlder?(): Promise<number>;
  };
  async function replay(history: History) {
    if (history.pagedReplay) return (await history.pagedReplay()).pages;
    const snapshot = await history.replay();
    return [typeof snapshot === 'string' ? snapshot : snapshot.buffer];
  }
  const histories: History[] = Array.from({ length: 8 }, () => new Scrollback());
  for (let round = 1; round <= 3; round++) {
    await measure('fill terminals ' + round, async () => {
      for (let j = 0; j < 500; j++) {
        for (const [i, h] of histories.entries()) {
          const line =
            '\x1b[32m› build ' + round + ' ' + i + ' ' + j + ' \x1b[0m' + 'x'.repeat(65) + '\r\n';
          h.append(Buffer.from(line.repeat(50).slice(0, 4000)).toString());
        }
        if (j % 25 === 0) await setImmediate();
      }
      await Promise.all(histories.map((h) => h.compressOlder?.()));
      return { terminals: histories.length };
    });
    await measure('last 25 lines ' + round, async () => {
      for (const h of histories) assert.ok(h.tail(25).includes('build ' + round));
      return { terminals: histories.length };
    });
    await measure('replay terminals ' + round, async () => {
      let maxReplyBytes = 0,
        replyBytes = 0,
        frames = 0;
      for (const h of histories) {
        let size = 0;
        for (const page of await replay(h)) {
          const frame = JSON.stringify({ buffer: page });
          const bytes = Buffer.byteLength(frame);
          maxReplyBytes = Math.max(maxReplyBytes, bytes);
          replyBytes += bytes;
          frames++;
          size += JSON.parse(frame).buffer.length;
          await setImmediate();
        }
        // A restored cursor or screen can precede the retained output.
        assert.ok(size >= 2_000_000);
      }
      return { maxReplyBytes, replyBytes, frames };
    });
  }
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-benchmark-')));
try {
  console.log(JSON.stringify({ node: process.version, platform: process.platform, ...memory() }));
  await changes(root);
  await terminals();
  await transcript(root);
} finally {
  rmSync(root, { recursive: true, force: true });
}
