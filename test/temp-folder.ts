import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Gives the test run one folder for temporary files and deletes it when the run ends.
 * Tests make folders with mkdtemp and do not delete them, and some hold whole git
 * repositories, so runs without this fill /tmp. Workers and the programs that tests
 * start find the folder through TMPDIR.
 */
export default function setup(): () => void {
  const folder = mkdtempSync(join(tmpdir(), 'sessionhub-test-run-'));
  process.env.TMPDIR = folder;
  return () => rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
}
