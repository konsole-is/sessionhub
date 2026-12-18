/**
 * Whether the tests run on Windows, which does not have `what`. For `it.skipIf`, so that
 * each test that Windows skips says why.
 */
export function windowsLacks(
  _what:
    | 'file modes'
    | 'socket files'
    | 'FIFOs'
    | 'names with these characters'
    | 'process groups'
    | 'arguments of two lines for a batch file',
): boolean {
  return process.platform === 'win32';
}

/**
 * `path` with `/` between its parts, also on Windows. Git configuration files and shell
 * scripts read a backslash as an escape.
 */
export function slashed(path: string): string {
  return process.platform === 'win32' ? path.replaceAll('\\', '/') : path;
}
