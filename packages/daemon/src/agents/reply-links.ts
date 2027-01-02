import MarkdownIt from 'markdown-it';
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

function punctuationStart(text: string, end: number) {
  while (end > 0 && ".,;:!?'".includes(text[end - 1]!)) end--;
  return end;
}

function* proseLinks(text: string) {
  const pattern = /(?<!\w)https?:\/\//gi;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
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
    const bare = punctuationStart(text, end);
    yield {
      url: text.slice(match.index, bare),
      punctuated: bare < end ? text.slice(match.index, end) : undefined,
    };
  }
}

// Parsing runs on the shared daemon thread within the Stop hook's deadline.
const MAX_REPLY_LENGTH = 512_000;
const markdown = new MarkdownIt('commonmark', { maxNesting: 64 });

function* webLinks(text: string): Generator<{ url: string; punctuated?: string }> {
  let blocks;
  try {
    blocks = markdown.parse(text, {});
  } catch {
    // A parser failure must not discard the other reminders for this turn.
    return;
  }
  let lines: string[] | undefined;
  for (const block of blocks) {
    // At its nesting limit markdown-it leaves the contents of the block out of the token stream.
    if (
      block.level === markdown.options.maxNesting - 1 &&
      block.map &&
      (block.type === 'blockquote_open' ||
        block.type === 'list_item_open' ||
        block.type.endsWith('_list_open'))
    ) {
      lines ??= text.split(/\r\n?|\n/);
      yield* proseLinks(lines.slice(...block.map).join('\n'));
    }
    let inLabel = false;
    for (const token of block.children ?? []) {
      if (token.type === 'link_open' || token.type === 'image') {
        const url = token.attrGet(token.type === 'image' ? 'src' : 'href');
        if (typeof url === 'string') yield { url };
        if (token.type === 'link_open') inLabel = true;
      } else if (token.type === 'link_close') inLabel = false;
      else if (!inLabel && token.type === 'code_inline' && !/\s/.test(token.content))
        yield { url: token.content };
      else if (!inLabel && token.type === 'text') yield* proseLinks(token.content);
    }
  }
}

function listedWithPunctuation(listed: Set<string>, bare: string, punctuated: string) {
  const full = URL.parse(punctuated)?.href;
  if (!full) return false;
  if (listed.has(full)) return true;
  // In "Try https://example.org/go!." the exclamation mark can belong to the saved URL.
  for (const saved of listed) {
    if (saved.startsWith(bare) && full.startsWith(saved)) return true;
  }
  return false;
}

/** Whether the final reply links to a result the agent cannot yet show with show_artifacts. */
export function hasMissingArtifact(
  store: Store,
  sessionId: string,
  startedAt: number,
  stop: HookEventParams,
): boolean {
  const text = replyText(stop, store, sessionId, startedAt);
  if (!text || text.length > MAX_REPLY_LENGTH || !/https?:\/\//i.test(text)) return false;
  const below = store.descendantsOf(sessionId).map((child) => child.id);
  const listed = new Set<string>();
  for (const { url } of store.artifactsOf([sessionId, ...below])) {
    if (url) listed.add(URL.parse(url)?.href ?? url);
  }
  for (const { url: link, punctuated } of webLinks(text)) {
    if (!/^https?:\/\//i.test(link)) continue;
    const url = URL.parse(link);
    if (!url || listed.has(url.href)) continue;
    if (punctuated && listedWithPunctuation(listed, url.href, punctuated)) continue;
    return true;
  }
  return false;
}
