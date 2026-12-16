import { homedir } from 'node:os';
import { join } from 'node:path';
import { envValue, readTrustRecord, replaceTrustRecord } from './trust-files.ts';
import type { WorktreePreparer } from './worktree-preparers.ts';

/** A `[projects."<path>"]` header line. The key is a basic or a literal TOML string. */
const PROJECT_HEADER = /^\s*\[\s*projects\s*\.\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*\]\s*(?:#.*)?$/;
const ANY_HEADER = /^\s*\[/;
const TRUSTED = /^\s*trust_level\s*=\s*(?:"trusted"|'trusted')\s*(?:#.*)?$/;

const ESCAPES: Record<string, string> = {
  b: '\b',
  t: '\t',
  n: '\n',
  f: '\f',
  r: '\r',
  e: '\x1b',
  '"': '"',
  '\\': '\\',
};

/** The value of a TOML string key, or null when it holds an escape that TOML does not have. */
function decodeKey(key: string): string | null {
  if (key.startsWith("'")) return key.slice(1, -1);
  let invalid = false;
  const value = key
    .slice(1, -1)
    .replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, escape: string) => {
      if (escape.length > 1) return String.fromCodePoint(parseInt(escape.slice(1), 16));
      const replacement = ESCAPES[escape];
      if (replacement === undefined) invalid = true;
      return replacement ?? '';
    });
  return invalid ? null : value;
}

function encodeKey(path: string): string {
  let escaped = '';
  for (const char of path) {
    const code = char.charCodeAt(0);
    if (char === '"' || char === '\\') escaped += `\\${char}`;
    else if (code < 0x20 || code === 0x7f) escaped += `\\u${code.toString(16).padStart(4, '0')}`;
    else escaped += char;
  }
  return `"${escaped}"`;
}

/** The project tables of a config.toml, keyed by path, as the lines of each table's body. */
function projectTables(lines: string[]): Map<string, string[]> {
  const tables = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of lines) {
    const header = PROJECT_HEADER.exec(line);
    if (header) {
      const key = decodeKey(header[1]!);
      current = [];
      if (key !== null) tables.set(key, current);
    } else if (ANY_HEADER.test(line)) {
      current = null;
    } else {
      current?.push(line);
    }
  }
  return tables;
}

/**
 * Codex keeps trust in config.toml, under CODEX_HOME or `~/.codex`, as
 * `[projects."<path>"]` with `trust_level = "trusted"`. The repository has no TOML
 * parser, so the preparer reads only project table headers and appends one table.
 */
export const codexPreparer: WorktreePreparer = {
  extraCopyFiles: [],
  async trust(mainCheckout, worktree, configDir) {
    const file = join(
      configDir ?? envValue('CODEX_HOME') ?? join(homedir(), '.codex'),
      'config.toml',
    );
    const text = readTrustRecord(file);
    // A multi-line string can hold lines that look like table headers.
    if (text === null || text.includes('"""') || text.includes("'''")) return;
    const key = encodeKey(worktree);
    const tables = projectTables(text.split(/\r?\n/));
    const main = tables.get(mainCheckout);
    if (!main?.some((line) => TRUSTED.test(line))) return;
    if (tables.has(worktree) || text.includes(key)) return;
    const separator = text.endsWith('\n') ? '' : '\n';
    replaceTrustRecord(file, `${text}${separator}\n[projects.${key}]\ntrust_level = "trusted"\n`);
  },
};
