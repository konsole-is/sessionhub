import MarkdownIt from 'markdown-it';
import { parseFragment } from 'parse5';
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
  while (end > 0 && ".,;:!?'~".includes(text[end - 1]!)) end--;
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
    let bare = punctuationStart(text, end);
    if (
      text[bare] === ';' &&
      /&(?:[a-z][a-z0-9]*|#\d+|#x[\da-f]+)$/i.test(text.slice(match.index, bare))
    ) {
      bare++;
    }
    const url = text.slice(match.index, bare);
    if (text[match.index - 1] === '<' && /&gt;$/i.test(url)) {
      yield { url: url.slice(0, -4) };
      continue;
    }
    yield {
      url,
      punctuated: bare < end ? text.slice(match.index, end) : undefined,
    };
  }
}

// Parsing runs on the shared daemon thread within the Stop hook's deadline.
const MAX_REPLY_LENGTH = 512_000;
const markdown = new MarkdownIt('commonmark', { maxNesting: 64 });

// The desktop keeps character references inside bare URLs only when the scheme is literal.
markdown.inline.ruler2.push('bare_url_text', ({ src, tokens }) => {
  if (!/[&*_]/.test(src)) return;
  let urlLevel: number | undefined;
  for (const token of tokens) {
    if (token.type === 'text') {
      for (const match of token.content.matchAll(/(https?:\/\/)|[\s<>"`|“”‘’]+/gi)) {
        urlLevel = match[1] ? token.level : undefined;
      }
    } else if (token.type === 'text_special') {
      if (urlLevel !== undefined && token.info === 'entity') token.content = token.markup;
    } else if (
      urlLevel !== undefined &&
      token.level >= urlLevel &&
      (token.tag === 'em' || token.tag === 'strong')
    ) {
      token.type = 'text';
      token.content = token.markup;
    } else urlLevel = undefined;
  }
});

function* htmlLinks(html: string) {
  if (!/<a\s/i.test(html)) return;
  const nodes = parseFragment(html).childNodes;
  while (nodes.length) {
    const node = nodes.pop()!;
    if (!('tagName' in node)) continue;
    if (node.tagName === 'a') {
      const url = node.attrs.find((attr) => attr.name === 'href')?.value.trim();
      if (url) yield { url };
    }
    for (const child of node.childNodes) nodes.push(child);
  }
}

function replyBlocks(text: string) {
  const blocks = markdown.parse(text, {});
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
      const [start, end] = block.map;
      const prefix = /^(?:[ \t]*(>[ \t]?|(?:[-+*]|\d{1,9}[.)])[ \t]))+/.exec(lines[start]!);
      if (!prefix) continue;
      const outer = prefix[0].slice(0, -prefix[1]!.length);
      const indent = outer.replace(/[^>\t]/g, ' ');
      for (let i = start; i < end; i++) {
        const line = lines[i]!;
        if (line.startsWith(outer) || line.startsWith(indent)) lines[i] = line.slice(outer.length);
      }
    }
  }
  return lines ? markdown.parse(lines.join('\n'), {}) : blocks;
}

function* webLinks(text: string): Generator<{ url: string; punctuated?: string }> {
  let blocks;
  try {
    blocks = replyBlocks(text);
  } catch {
    // A parser failure must not discard the other reminders for this turn.
    return;
  }
  for (const block of blocks) {
    if (block.type === 'html_block') yield* htmlLinks(block.content);
    let inLabel = false;
    for (const token of block.children ?? []) {
      if (token.type === 'link_open' || token.type === 'image') {
        const url = token.attrGet(token.type === 'image' ? 'src' : 'href');
        if (typeof url === 'string') yield { url };
        if (token.type === 'link_open') inLabel = true;
      } else if (token.type === 'html_inline') {
        if (/^<\/a\s*>$/i.test(token.content)) inLabel = false;
        for (const link of htmlLinks(token.content)) {
          inLabel = true;
          yield link;
        }
      } else if (token.type === 'link_close') inLabel = false;
      else if (!inLabel && token.type === 'code_inline' && !/\s/.test(token.content))
        yield { url: token.content };
      else if (!inLabel && token.type === 'text') yield* proseLinks(token.content);
    }
  }
}

function normalizedUrl(value: string) {
  const url = URL.parse(value);
  return (
    url &&
    markdown.normalizeLink(url.href).replace(/%[\da-f]{2}/gi, (escape) => escape.toUpperCase())
  );
}

function listedWithPunctuation(listed: Set<string>, bare: string, punctuated: string) {
  const full = normalizedUrl(punctuated);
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
  if (!text || text.length > MAX_REPLY_LENGTH || !/http|&#/i.test(text)) return false;
  const below = store.descendantsOf(sessionId).map((child) => child.id);
  const listed = new Set<string>();
  for (const { url } of store.artifactsOf([sessionId, ...below])) {
    if (url) listed.add(normalizedUrl(url) ?? url);
  }
  for (const { url: link, punctuated } of webLinks(text)) {
    if (!/^https?:\/\//i.test(link)) continue;
    const url = normalizedUrl(link);
    if (!url || listed.has(url)) continue;
    if (punctuated && listedWithPunctuation(listed, url, punctuated)) continue;
    return true;
  }
  return false;
}
