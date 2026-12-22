import type { Element, ElementContent, Root } from 'hast';
import { align } from './reviewDiff.ts';

function content(node: Element | Root): ElementContent[] {
  const children: Root['children'] = node.children;
  return children.filter(
    (child): child is ElementContent =>
      child.type === 'element' || (child.type === 'text' && !!child.value.trim()),
  );
}

function key(node: ElementContent) {
  return JSON.stringify(node, (field, value) => (field === 'position' ? undefined : value));
}

function rowsOf(node: ElementContent) {
  if (node.type !== 'element') return;
  if (node.tagName === 'ul' || node.tagName === 'ol') return node;
  if (node.tagName === 'table') {
    return node.children.find(
      (child): child is Element => child.type === 'element' && child.tagName === 'tbody',
    );
  }
}

function plainText(node: ElementContent): string {
  if (node.type === 'text') return node.value;
  return node.type === 'element' ? node.children.map(plainText).join('') : '';
}

function labelColumns(table: Element) {
  const head = content(table).find((node) => node.type === 'element' && node.tagName === 'thead');
  const body = rowsOf(table);
  if (!head || head.type !== 'element' || !body) return;
  const header = content(head)[0];
  if (header?.type !== 'element') return;
  const labels = content(header).map(plainText);
  if (labels.length < 4 || labels.some((label) => !label)) return;
  table.properties.dataWide = true;
  for (const row of content(body)) {
    if (row.type !== 'element') continue;
    content(row).forEach((cell, index) => {
      if (cell.type === 'element') cell.properties.dataLabel = labels[index];
    });
  }
}

function blockKey(node: ElementContent) {
  const rows = rowsOf(node);
  if (!rows || node.type !== 'element') return key(node);
  return key({
    ...node,
    children: node === rows ? [] : node.children.filter((child) => child !== rows),
  });
}

function mark(node: ElementContent, sign: '+' | '-'): Element {
  if (node.type === 'element' && (node.tagName === 'tr' || node.tagName === 'li')) {
    return { ...node, properties: { ...node.properties, dataSign: sign } };
  }
  return { type: 'element', tagName: 'div', properties: { dataSign: sign }, children: [node] };
}

function rowContent(parent: Element) {
  const rows = content(parent);
  if (parent.tagName !== 'ol') return rows;
  const start = Number(parent.properties.start ?? 1);
  return rows.map((row, i) =>
    row.type === 'element'
      ? {
          ...row,
          properties: { ...row.properties, value: row.properties.value ?? String(start + i) },
        }
      : row,
  );
}

function rowKeys(rows: ElementContent[]) {
  const keys = rows.map((row) => {
    if (row.type === 'element' && row.tagName === 'tr') {
      const field = content(row)[0];
      if (field) return key(field);
    }
    return key(row);
  });
  return new Set(keys).size === keys.length ? keys : rows.map(key);
}

function changes(
  before: ElementContent[],
  after: ElementContent[],
  blocks: boolean,
): ElementContent[] {
  const a = blocks ? before.map(blockKey) : rowKeys(before);
  const b = blocks ? after.map(blockKey) : rowKeys(after);
  const result: ElementContent[] = [];
  for (const [i, j] of align(a, b)) {
    const old = i === null ? undefined : before[i];
    const next = j === null ? undefined : after[j];
    if (old && next) {
      const from = blocks && rowsOf(old);
      const to = blocks && rowsOf(next);
      if (from && to) {
        to.children = changes(rowContent(from), rowContent(to), false);
        result.push(next);
        continue;
      }
      if (key(old) === key(next)) {
        result.push(next);
        continue;
      }
    }
    if (old) result.push(mark(old, '-'));
    if (next) result.push(mark(next, '+'));
  }
  return result;
}

export function markdownDiff(before: Root, after: Root) {
  after.children = changes(content(before), content(after), true);
  for (const node of after.children) {
    if (node.type !== 'element') continue;
    const block = node.properties.dataSign ? node.children[0] : node;
    if (block?.type === 'element' && block.tagName === 'table') labelColumns(block);
  }
}
