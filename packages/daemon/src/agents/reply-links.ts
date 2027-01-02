import { fromMarkdown } from 'mdast-util-from-markdown';
import type { HookEventParams } from '@sessionhub/protocol';
import type { Store } from '../store/store.ts';
import { transcriptEntries } from './transcript.ts';

function replyText(stop: HookEventParams, store: Store, sessionId: string, startedAt: number) {
  const text = stop.payload.last_assistant_message;
  if (typeof text === 'string') return text;
  const file = store.getSession(sessionId)?.transcriptPath;
  if (!file) return;
  const last = transcriptEntries(file, undefined, stop.agent, 'afterLastTool').at(-1);
  if (last?.role === 'assistant' && last.at >= startedAt && last.at <= stop.at) return last.text;
}

// In "(https://example.org/page(v2))." only the outer pair belongs to the sentence.
function proseUrl(value: string) {
  const closers: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!;
    const open = '([{'.indexOf(char);
    if (open !== -1) closers.push(')]}'[open]!);
    else if (')]}'.includes(char) && closers.pop() !== char) return value.slice(0, i);
  }
  let end = value.length;
  while (end && ".,;:!?'".includes(value[end - 1]!)) end--;
  return value.slice(0, end);
}

function webLinks(text: string) {
  const links = new Set<string>();
  const definitions = new Map<string, string>();
  const references = new Set<string>();
  function add(value: string) {
    if (!/^https?:\/\//i.test(value)) return;
    const url = URL.parse(value);
    if (url) links.add(url.href);
  }
  function visit(node: ReturnType<typeof fromMarkdown>['children'][number]) {
    if (node.type === 'link' || node.type === 'image') add(node.url);
    else if (node.type === 'definition') {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    } else if (node.type === 'linkReference' || node.type === 'imageReference')
      references.add(node.identifier);
    else if (node.type === 'inlineCode' && !/\s/.test(node.value)) add(node.value);
    else if (node.type === 'text') {
      for (const [url] of node.value.matchAll(/\bhttps?:\/\/[^\s<>"`|“”‘’]+/gi)) add(proseUrl(url));
    } else if ('children' in node) node.children.forEach(visit);
  }
  fromMarkdown(text).children.forEach(visit);
  for (const id of references) add(definitions.get(id) ?? '');
  return links;
}

/** Whether the final reply links to a result the agent cannot yet show with show_artifacts. */
export function hasMissingArtifact(
  store: Store,
  sessionId: string,
  startedAt: number,
  stop: HookEventParams,
): boolean {
  const text = replyText(stop, store, sessionId, startedAt);
  // Markdown parsing runs on the daemon thread, within the Stop hook's deadline.
  if (!text || text.length > 32_768 || !/https?:\/\//i.test(text)) return false;
  const missing = webLinks(text);
  if (!missing.size) return false;
  const below = store.descendantsOf(sessionId).map((child) => child.id);
  for (const { url } of store.artifactsOf([sessionId, ...below])) {
    if (url) missing.delete(URL.parse(url)?.href ?? url);
  }
  return missing.size > 0;
}
