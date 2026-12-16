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
/** A file name that ends in an extension, such as `index.ts` or `README.md`. */
const EXTENSION = /\.[a-z][\w]*$/i;

/**
 * The file paths in `text`: text with a `/`, or a name with an extension, that is not a web
 * address. The daemon decides later which of them name files.
 */
export function findPaths(text: string): PathMatch[] {
  const found: PathMatch[] = [];
  for (const match of text.matchAll(CANDIDATE)) {
    const start = match.index;
    const before = text.slice(0, start);
    // The path part of a web address, such as `//x.io/a.ts` after `https:`.
    if (/[a-z][\w+.-]*:\/*$/i.test(before)) continue;
    const line = match[1] === undefined ? null : Number(match[1]);
    let path = match[0].replace(/:\d+(?::\d+)?$/, '');
    // A full stop or a hyphen at the end belongs to the sentence, not to the path.
    if (line === null) path = path.replace(/[.-]+$/, '');
    if (!isPathLike(path)) continue;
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
  return { path, line };
}
