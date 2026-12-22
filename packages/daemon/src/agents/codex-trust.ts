import { homedir } from 'node:os';
import { join } from 'node:path';
import { envValue, readTrustRecord, replaceTrustRecord } from './trust-files.ts';
import type { WorktreePreparer } from './worktree-preparers.ts';

/** A `[projects."<path>"]` header line. The key is a basic or a literal TOML string. */
const PROJECT_HEADER = /^\s*\[\s*projects\s*\.\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*\]\s*(?:#.*)?$/;
const ANY_HEADER = /^\s*\[/;
/** Any other line that names the projects table: a header, a dotted key or an inline table. */
const OTHER_PROJECTS = /^\s*(?:\[\[?\s*)?(?:projects|"projects"|'projects')\s*[.=\]]/;
const TRUST_LEVEL_KEY = /^\s*(?:trust_level|"trust_level"|'trust_level')\s*=/;
const TRUSTED =
  /^\s*(?:trust_level|"trust_level"|'trust_level')\s*=\s*(?:"trusted"|'trusted')\s*(?:#.*)?$/;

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

/** The value of a TOML string key, or null when it holds an escape that TOML does not allow. */
function decodeKey(key: string): string | null {
  if (key.startsWith("'")) return key.slice(1, -1);
  let invalid = false;
  const value = key
    .slice(1, -1)
    .replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, escape: string) => {
      if (escape.length > 1) {
        const code = parseInt(escape.slice(1), 16);
        // TOML allows Unicode scalar values only.
        if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) invalid = true;
        return invalid ? '' : String.fromCodePoint(code);
      }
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

/**
 * The project tables of a config.toml, keyed by path, as the lines of each table's body.
 * Null when a project key comes twice or does not decode, when a project table sets
 * `trust_level`, `"trust_level"` or `'trust_level'` twice, or when any other line, in any
 * table, starts with `projects`, `"projects"` or `'projects'` as a key, as a header or not.
 */
function projectTables(lines: string[]): Map<string, string[]> | null {
  const tables = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of lines) {
    const header = PROJECT_HEADER.exec(line);
    if (header) {
      const key = decodeKey(header[1]!);
      if (key === null || tables.has(key)) return null;
      current = [];
      tables.set(key, current);
    } else if (OTHER_PROJECTS.test(line)) {
      return null;
    } else if (ANY_HEADER.test(line)) {
      current = null;
    } else {
      current?.push(line);
    }
  }
  for (const body of tables.values())
    if (body.filter((line) => TRUST_LEVEL_KEY.test(line)).length > 1) return null;
  return tables;
}

/**
 * Codex keeps trust in config.toml, under CODEX_HOME or `~/.codex`, as
 * `[projects."<path>"]` with `trust_level = "trusted"`. The preparer reads only project table headers and appends one table.
 */
export const codexPreparer: WorktreePreparer = {
  extraCopyFiles: [],
  async trust(mainCheckout, worktree, configDir, mayTrust) {
    const file = join(
      configDir ?? envValue('CODEX_HOME') ?? join(homedir(), '.codex'),
      'config.toml',
    );
    const text = readTrustRecord(file);
    // A multi-line string can hold lines that look like table headers.
    if (text === null || text.includes('"""') || text.includes("'''")) return;
    const key = encodeKey(worktree);
    const tables = projectTables(text.split(/\r?\n/));
    if (tables === null) return;
    const main = tables.get(mainCheckout);
    if (!main?.some((line) => TRUSTED.test(line))) return;
    if (tables.has(worktree) || text.includes(key)) return;
    const separator = text.endsWith('\n') ? '' : '\n';
    replaceTrustRecord(
      file,
      `${text}${separator}\n[projects.${key}]\ntrust_level = "trusted"\n`,
      mayTrust,
    );
  },
};
