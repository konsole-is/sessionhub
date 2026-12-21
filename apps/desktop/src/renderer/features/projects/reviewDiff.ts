import { parseMarkdown } from '../overview/Markdown.tsx';

type Pair = [number | null, number | null];

/** Align stable keys in order. A move remains visible as a deletion and insertion. */
export function align(before: string[], after: string[]): Pair[] {
  const result: Pair[] = [];
  let i = 0;
  let m = before.length,
    n = after.length;
  while (i < m && i < n && before[i] === after[i]) {
    result.push([i, i]);
    i++;
  }
  while (m > i && n > i && before[m - 1] === after[n - 1]) {
    m--;
    n--;
  }
  let j = i;
  // Bound memory for large pasted documents. The middle can always be shown as one replacement.
  if ((m - i) * (n - i) <= 1_000_000 && m > i && n > i) {
    const start = i;
    const length = Array.from({ length: m - i + 1 }, () => new Uint32Array(n - i + 1));
    const at = (a: number, b: number) => length[a - start]![b - start]!;
    for (let a = m - 1; a >= start; a--) {
      for (let b = n - 1; b >= start; b--) {
        length[a - start]![b - start] =
          before[a] === after[b] ? at(a + 1, b + 1) + 1 : Math.max(at(a + 1, b), at(a, b + 1));
      }
    }
    while (i < m && j < n) {
      if (before[i] === after[j]) result.push([i++, j++]);
      else if (at(i + 1, j) >= at(i, j + 1)) result.push([i++, null]);
      else result.push([null, j++]);
    }
  }
  while (i < m) result.push([i++, null]);
  while (j < n) result.push([null, j++]);
  while (i < before.length) result.push([i++, j++]);
  return result;
}

function tables(lines: string[]) {
  let ambiguous = false;
  const keys = lines.map((line) => 'line:' + line);
  const cells = (row: string) =>
    row
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((cell) => cell.trim());
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i]!;
    const marker = header.trimStart().match(/^(?:\x60{3,}|~{3,})/)?.[0];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = '';
      continue;
    }
    if (fence || !header.includes('|') || header.startsWith('    ')) continue;
    const delimiter = cells(lines[i + 1] ?? '');
    if (delimiter.length !== cells(header).length || !delimiter.every((c) => /^:?-+:?$/.test(c)))
      continue;
    const start = i + 2;
    let end = start;
    while (lines[end]?.includes('|')) end++;
    const rows = lines.slice(start, end).map(cells);
    const fields = rows.map((row) => row[0]);
    if (
      new Set(fields).size === fields.length &&
      fields.every(Boolean) &&
      rows.every((row) => row.length === delimiter.length)
    ) {
      for (let row = start; row < end; row++)
        keys[row] = JSON.stringify([header, fields[row - start]]);
    } else ambiguous = true;
    i = end - 1;
  }
  return { keys, ambiguous };
}

function unevenTable(node: ReturnType<typeof parseMarkdown>['children'][number]): boolean {
  if (node.type === 'table') {
    const width = node.children[0]?.children.length;
    return node.children.some((row) => row.children.length !== width);
  }
  return 'children' in node && node.children.some(unevenTable);
}

export function needsSource(value: string) {
  return (
    /<[/!?a-z]|\]\(|^\s*\[.*?\]:/im.test(value) ||
    (value.includes('|') &&
      (tables(value.split('\n')).ambiguous || parseMarkdown(value).children.some(unevenTable)))
  );
}

/** Preserve every line and its indentation. A unique first column identifies a Markdown table row. */
export function diffLines(before: string, after: string): string[] {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  return align(tables(a).keys, tables(b).keys).flatMap(([i, j]) => {
    if (i === null) return ['+ ' + b[j!]];
    if (j === null) return ['- ' + a[i]];
    return a[i] === b[j] ? ['  ' + a[i]] : ['- ' + a[i], '+ ' + b[j]];
  });
}
