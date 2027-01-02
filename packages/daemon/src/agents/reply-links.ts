import { fromMarkdown } from 'mdast-util-from-markdown';
import type { HookEventParams } from '@sessionhub/protocol';
import type { Store } from '../store/store.ts';
import { transcriptEntries } from './transcript.ts';

function replyText(stop: HookEventParams, store: Store, sessionId: string, startedAt: number) {
  const text = stop.payload.last_assistant_message;
  if (typeof text === 'string') return text;
  const file = store.getSession(sessionId)?.transcriptPath;
  if (!file) return;
  try {
    const last = transcriptEntries(file, undefined, stop.agent, 'reply').at(-1);
    if (last?.role === 'assistant' && last.at >= startedAt && last.at <= stop.at) return last.text;
  } catch {
    return;
  }
}

function* proseLinks(text: string) {
  const pattern = /(?<!\w)([*_~]{0,3})https?:\/\//gi;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const emphasis = match[1]!;
    const start = match.index + emphasis.length;
    // In "(https://example.org/page(v2))." only the outer pair belongs to the sentence.
    const closers: string[] = [];
    let end = pattern.lastIndex;
    while (end < text.length) {
      const char = text[end]!;
      if (/[\s<>"`|“”‘’]/.test(char)) break;
      const open = '([{'.indexOf(char);
      if (open !== -1) closers.push(')]}'[open]!);
      else if (')]}'.includes(char) && closers.pop() !== char) break;
      end++;
    }
    pattern.lastIndex = end;
    while (end > start && ".,;:!?'".includes(text[end - 1]!)) end--;
    const url = text.slice(start, end);
    yield emphasis && url.endsWith(emphasis) ? url.slice(0, -emphasis.length) : url;
  }
}

function* markdownLinks(text: string) {
  const definitions = new Map<string, string>();
  const references = new Set<string>();
  const nodes = fromMarkdown(text).children.map((node) => ({ node, inLabel: false }));
  for (const { node, inLabel } of nodes) {
    if (node.type === 'link' || node.type === 'image') yield node.url;
    else if (node.type === 'definition') {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    } else if (node.type === 'linkReference' || node.type === 'imageReference')
      references.add(node.identifier);
    else if (!inLabel && node.type === 'inlineCode' && !/\s/.test(node.value)) yield node.value;
    else if (!inLabel && node.type === 'text') yield* proseLinks(node.value);
    if ('children' in node) {
      const label = inLabel || node.type === 'link' || node.type === 'linkReference';
      for (const child of node.children) nodes.push({ node: child, inLabel: label });
    }
  }
  for (const id of references) yield definitions.get(id) ?? '';
}

function expandTabs(line: string) {
  let added = 0;
  return line.replace(/\t/g, (_, offset: number) => {
    const width = 4 - ((offset + added) % 4);
    added += width - 1;
    return ' '.repeat(width);
  });
}

function* outsideFences(text: string) {
  const containers: string[] = [];
  const quote = /^ {0,3}> ?/;
  let fence: string | undefined;
  for (const [raw] of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    let line = expandTabs(raw.trimEnd());
    for (const [depth, prefix] of containers.entries()) {
      if (prefix !== '>' && !line) continue;
      const required = prefix === '>' ? quote.exec(line)?.[0] : prefix;
      if (!required || !line.startsWith(required)) {
        containers.length = depth;
        fence = undefined;
        break;
      }
      line = line.slice(required.length);
    }
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})$/.exec(line)?.[1];
      if (closing?.startsWith(fence)) fence = undefined;
      continue;
    }
    // Each blank line can continue every enclosing list without consuming any indentation.
    while (line && containers.length < 64) {
      const marker = quote.exec(line)?.[0];
      if (marker) {
        containers.push('>');
        line = line.slice(marker.length);
        continue;
      }
      const item = /^( {0,3}(?:[-+*]|\d{1,9}[.)]))( +|$)/.exec(line);
      if (!item) break;
      const spaces = item[2]!.length;
      const indent = item[1]!.length + (spaces >= 1 && spaces <= 4 ? spaces : 1);
      containers.push(' '.repeat(indent));
      line = line.slice(indent);
    }
    fence = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
    if (!fence) yield line;
  }
}

function* webLinks(text: string) {
  // Markdown parsing runs on the daemon thread, within the Stop hook's deadline.
  if (text.length <= 32_768 && (text.match(/[^\p{L}\p{N}\s]/gu)?.length ?? 0) <= 512) {
    try {
      yield* markdownLinks(text);
      return;
    } catch {
      // A parser failure must not discard the other reminders for this turn.
    }
  }
  for (const line of outsideFences(text)) yield* proseLinks(line);
}

/** Whether the final reply links to a result the agent cannot yet show with show_artifacts. */
export function hasMissingArtifact(
  store: Store,
  sessionId: string,
  startedAt: number,
  stop: HookEventParams,
): boolean {
  const text = replyText(stop, store, sessionId, startedAt);
  if (!text || !/https?:\/\//i.test(text)) return false;
  const below = store.descendantsOf(sessionId).map((child) => child.id);
  const listed = new Set<string>();
  for (const { url } of store.artifactsOf([sessionId, ...below])) {
    if (url) listed.add(URL.parse(url)?.href ?? url);
  }
  for (const link of webLinks(text)) {
    if (!/^https?:\/\//i.test(link)) continue;
    const url = URL.parse(link);
    if (url && !listed.has(url.href)) return true;
  }
  return false;
}
