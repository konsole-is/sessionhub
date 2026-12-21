/** Whether `path` is an absolute Windows path, such as `C:\repo`, `C:/repo` or `//server/share`. */
export function isWindowsPath(path: string): boolean {
  return /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(path);
}

/** Splits a path into the folder that holds it and its last part, without a slash at the end. */
export function splitPath(path: string): { parent: string; name: string } {
  // On Linux and macOS, a backslash can be part of a name.
  const windows = isWindowsPath(path);
  const trimmed = path.replace(windows ? /[\\/]+$/ : /\/+$/, '');
  const slash = Math.max(trimmed.lastIndexOf('/'), windows ? trimmed.lastIndexOf('\\') : -1);
  return { parent: trimmed.slice(0, Math.max(slash, 0)), name: trimmed.slice(slash + 1) };
}

/** The last part of a path, or the path itself when it has none, such as `/`. */
export function folderName(path: string): string {
  return splitPath(path).name || path;
}

/**
 * The path of the absolute path `path` from the folder `root`, with `/` between its parts, or
 * null when it is not below `root`. Compares the names as text, on Windows without case.
 */
export function pathBelow(root: string, path: string): string | null {
  const windows = isWindowsPath(root);
  const plain = (text: string) => (windows ? text.replaceAll('\\', '/') : text);
  const compared = (text: string) => (windows ? plain(text).toLowerCase() : text);
  const start = plain(root).replace(/\/+$/, '') + '/';
  return compared(path).startsWith(compared(start)) ? plain(path).slice(start.length) : null;
}

export function normalizeAbsolutePath(path: string, windows = isWindowsPath(path)): string {
  const plain = windows ? path.replaceAll('\\', '/') : path;
  const parts = plain.split('/').filter(Boolean);
  let root = '';
  if (windows) {
    root = plain.startsWith('//') ? '//' + parts.splice(0, 2).join('/') : parts.shift()!;
  }
  const names: string[] = [];
  for (const part of parts) {
    if (part === '..') names.pop();
    else if (part !== '.') names.push(part);
  }
  return root + '/' + names.join('/');
}

export function sessionPathKey(cwd: string, path: string): string {
  const windows = isWindowsPath(cwd);
  const plain = windows ? path.replaceAll('\\', '/') : path;
  let absolute = plain;
  if (windows && plain.startsWith('/') && !plain.startsWith('//')) {
    const root = cwd.replaceAll('\\', '/').match(/^(?:[a-z]:|\/\/[^/]+\/[^/]+)/i);
    absolute = (root?.[0] ?? '') + plain;
  } else if (!plain.startsWith('/') && !(windows && isWindowsPath(plain))) {
    absolute = cwd + '/' + plain;
  }
  const result = normalizeAbsolutePath(absolute, windows);
  return windows ? result.toLowerCase() : result;
}
