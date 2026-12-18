/** A file path in a line of terminal text. */
export interface PathMatch {
  /** The index of the first character of the match, with its `:line:column`. */
  start: number;
  /** The index after the last character of the match. */
  end: number;
  path: string;
  line: number | null;
}

// A run of the characters that file paths use, with an optional :line or :line:column after it.
const CANDIDATE = /[\w.@+~/-]+(?::(\d+)(?::\d+)?)?/g;
// The same on Windows, where a path can start with a drive and can have `\` between its parts.
const WINDOWS_CANDIDATE = /(?:\b[a-z]:(?=[\\/]))?[\w.@+~/\\-]+(?::(\d+)(?::\d+)?)?/gi;
/** The start of a path on a network share, such as `\\server\share\a.ts`. */
const SHARE = /^\\\\[\w.-]+\\[\w.-]/;
/** A file name that ends in an extension, such as `index.ts` or `README.md`. */
const EXTENSION = /\.[a-z][\w]*$/i;

/**
 * The file paths in `text`: text with a `/`, or a name with an extension, that is not a web
 * address. With `windows`, also a path such as `C:\repo\a.ts` or `src\a.ts`. The daemon
 * decides later which of them name files.
 */
export function findPaths(text: string, windows = false): PathMatch[] {
  const found: PathMatch[] = [];
  for (const match of text.matchAll(windows ? WINDOWS_CANDIDATE : CANDIDATE)) {
    const start = match.index;
    const before = text.slice(0, start);
    // The path part of a web address, such as `//x.io/a.ts` after `https:`.
    if (/[a-z][\w+.-]*:\/*$/i.test(before)) continue;
    const line = match[1] === undefined ? null : Number(match[1]);
    let path = match[0].replace(/:\d+(?::\d+)?$/, '');
    // A full stop or a hyphen at the end belongs to the sentence, not to the path.
    if (line === null) path = path.replace(/[.-]+$/, '');
    const isShare = windows && SHARE.test(path);
    if (!isShare && !isPathLike(windows ? path.replaceAll('\\', '/') : path)) continue;
    const end = start + (line === null ? path.length : match[0].length);
    found.push({ start, end, path, line });
  }
  return found;
}

function isPathLike(path: string): boolean {
  if (!/[a-z]/i.test(path)) return false;
  if (path.includes('/')) return !path.startsWith('//');
  // A name without a folder needs an extension. Version numbers and abbreviations such as
  // `v2.0` and `e.g` have a short part before the extension.
  return EXTENSION.test(path) && /^[\w@+~-]{2,}\./.test(path) && !/^v?\d/.test(path);
}

/** The path and the line of a `file://` URL on this computer, from an OSC 8 terminal link. */
export function pathOfFileUrl(url: string): { path: string; line: number | null } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'file:') return null;
  if (parsed.hostname !== '' && parsed.hostname !== 'localhost') return null;
  let path = decodeURIComponent(parsed.pathname);
  let line: number | null = null;
  const anchor = /^#L(\d+)/.exec(parsed.hash);
  if (anchor) line = Number(anchor[1]);
  const suffix = /:(\d+)(?::\d+)?$/.exec(path);
  if (suffix) {
    line = Number(suffix[1]);
    path = path.slice(0, suffix.index);
  }
  // The URL of `C:\a.ts` is `file:///C:/a.ts`.
  if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
  return { path, line };
}

/** The cells of one line of the terminal, as xterm.js gives them. */
export interface CellLine {
  length: number;
  getCell(x: number): { getChars(): string; getWidth(): number } | undefined;
}

/**
 * The text of a terminal line, and for each of its characters the column of its cell, from 0.
 * `cells[text.length]` is the width of the line. A wide character, such as 界, takes two
 * cells and one character, so string indexes and columns differ after it.
 */
export function cellText(line: CellLine): { text: string; cells: number[] } {
  let text = '';
  const cells: number[] = [];
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x);
    // The second cell of a wide character has no characters and no width.
    if (!cell || cell.getWidth() === 0) continue;
    const chars = cell.getChars() || ' ';
    for (let index = 0; index < chars.length; index++) cells.push(x);
    text += chars;
  }
  cells.push(line.length);
  return { text, cells };
}
