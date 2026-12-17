import {
  AUTO_FIX_MESSAGE_LIMIT,
  blockMessage,
  partSummary,
  splitBlocks,
  type AutoFixItem,
} from './auto-fix-messages.ts';

/** The saved log of one failed check, as a CI result message names it. */
export interface CiBlockLog {
  check: { name: string; url: string | null };
  /** Relative to the session folder; null when the log is not available. */
  path: string | null;
  bytes: number;
}

/** A size in bytes, as "84 KB" or "2.1 MB". */
function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Number((bytes / 1024 / 1024).toFixed(1))} MB`;
}

/**
 * The block of one CI result of the pull request `label`, such as "acme/widgets #120", on the
 * commit `commit`. It starts with the `[sessionhub checks ...]` reference, and names each
 * failed check of `logs` on its own line.
 */
export function ciBlock(
  label: string,
  commit: string,
  result: { outcome: 'passed' | 'failed'; total: number; logs: CiBlockLog[] },
): string {
  const reference = `[sessionhub checks · ${label} · ${commit.slice(0, 7)}]`;
  const checks = result.total === 1 ? 'check' : 'checks';
  if (result.outcome === 'passed')
    return `${reference} ${result.total === 1 ? 'The one check passed.' : `All ${result.total} checks passed.`}`;
  const lines = result.logs.map(({ check, path, bytes }) => {
    const log = path ? `log: ${path} (${size(bytes)})` : 'log not available';
    return `  ${[check.name, check.url, log].filter(Boolean).join('  ')}`;
  });
  return [`${reference} ${result.logs.length} of ${result.total} ${checks} failed:`, ...lines].join(
    '\n',
  );
}

/**
 * The messages that type CI results into a session: as few as fit in `limit` characters
 * each, without the instructions. Each starts with a line that says how many results it
 * holds and of which pull requests, and ends with the owner's instructions once.
 */
export function ciMessages(
  items: AutoFixItem[],
  instructions: string,
  limit = AUTO_FIX_MESSAGE_LIMIT,
): string[] {
  return splitBlocks(items, limit).map((part) => {
    const { count, labels } = partSummary(part);
    const head = `CI results: ${count} ${count === 1 ? 'result' : 'results'} on ${labels}.`;
    return blockMessage(head, part, instructions);
  });
}
