/// <reference types="./markdown-it-footnote.d.ts" />
import MarkdownIt, { type StateInline, type Token } from 'markdown-it';
import footnote from 'markdown-it-footnote';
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
    const last =
      transcriptEntries(file, undefined, stop.agent, 'reply').at(-1) ??
      transcriptEntries(file, MAX_REPLY_RECORD_BYTES, stop.agent, 'reply').at(-1);
    if (last?.role === 'assistant' && last.at >= startedAt && last.at <= stop.at) return last.text;
  } catch {
    return;
  }
}

function trimProseUrl(url: string, parenBalance: number) {
  const ipv6Host = /^https?:\/\/\[[\da-f:.]+\]/i.exec(url)?.[0];
  let end = url.length;
  while (end > (ipv6Host?.length ?? 0)) {
    const char = url[end - 1]!;
    if (char === ')' && parenBalance < 0) parenBalance++;
    else if (!".,;:!?'~]".includes(char)) break;
    end--;
  }
  if (url[end] === ';' && /&(?:[a-z][a-z0-9]*|#\d+|#x[\da-f]+)$/i.test(url.slice(0, end))) {
    end++;
  }
  return url.slice(0, end);
}

const PROSE_URL = /(?<!\w)https?:\/\/|(?<![\w@/])(?<www>www\.)(?=[\p{L}\d])/iu;
const PROSE_EMAIL = /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const ADDRESS = new RegExp(`(?<email>${PROSE_EMAIL.source})|${PROSE_URL.source}`, 'iu');
const URL_ESCAPE = /\\([|()\\])/g;
const URL_BREAK = /[\s<>"`“”‘’]/;
const URL_BOUNDARIES = new RegExp(`(https?://|www\\.)|${URL_BREAK.source}+`, 'gi');

function* proseLinks(text: string, closingLengths?: Map<number, number>) {
  const pattern = new RegExp(ADDRESS, 'giu');
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.groups?.email) continue;
    const scheme = match.groups?.www ? 'http://' : '';
    const before = text[match.index - 1];
    // In "(https://example.org/page(v2))." only the outer pair belongs to the sentence.
    let parenBalance = 0;
    let brackets = 0;
    let end = pattern.lastIndex;
    while (end < text.length) {
      const char = text[end]!;
      if (URL_BREAK.test(char)) break;
      if (char === '(') parenBalance++;
      else if (char === ')') {
        if (
          parenBalance <= 0 &&
          before === '(' &&
          /^[/,;|]?\((?:https?:\/\/|www\.)/i.test(text.slice(end + 1))
        )
          break;
        parenBalance--;
      } else if (char === '[') brackets++;
      else if (char === ']') {
        if (!brackets && before === '[') break;
        if (/^\((?:https?:\/\/|www\.)/i.test(text.slice(end + 1))) break;
        if (brackets) brackets--;
      }
      end++;
    }
    pattern.lastIndex = end;
    const raw = scheme + text.slice(match.index, end);
    const bare = trimProseUrl(raw, parenBalance);
    const closingLength = closingLengths?.get(match.index + bare.length - scheme.length);
    const trimmed = closingLength ? bare.slice(0, -closingLength) : bare;
    const url = trimmed.replace(URL_ESCAPE, '$1');
    if (before === '<' && /&gt;$/i.test(url)) {
      yield { url: url.slice(0, -4) };
      continue;
    }
    const boundary = raw.search(/\](?:\(|\[)/);
    // The desktop percent-encodes backslashes in bare links.
    const rendered = (boundary < 0 ? trimmed : raw.slice(0, boundary)).replaceAll('\\', '%5C');
    yield {
      url,
      punctuated: raw === trimmed ? undefined : raw.replace(URL_ESCAPE, '$1'),
      rendered: rendered === url ? undefined : rendered,
    };
  }
}

// Parsing runs on the shared daemon thread within the Stop hook's deadline.
const MAX_REPLY_LENGTH = 512_000;
// JSON can use six bytes per UTF-16 code unit, plus metadata around the reply.
const MAX_REPLY_RECORD_BYTES = 6 * MAX_REPLY_LENGTH + 64 * 1024;
const markdown = new MarkdownIt('commonmark', { maxNesting: 64 })
  .enable('table')
  .use(footnote)
  .disable(['footnote_inline', 'footnote_ref', 'footnote_tail']);

const bareUrlEnd = new WeakMap<StateInline, number>();

// The desktop ends a bare URL at ]( or ][ even when Markdown could start a link at [.
markdown.inline.ruler.before('link', 'bare_url_bracket', (state, silent) => {
  if (silent || state.src[state.pos] !== '[') return false;
  if (state.pos >= (bareUrlEnd.get(state) ?? 0)) {
    let start = state.pending.length;
    while (start && state.pending[start - 1] !== '[' && !URL_BREAK.test(state.pending[start - 1]!))
      start--;
    if (!PROSE_URL.test(state.pending.slice(start))) return false;
    let end = state.pos;
    while (end < state.posMax && !URL_BREAK.test(state.src[end]!)) end++;
    bareUrlEnd.set(state, end);
  }
  state.pending += '[';
  state.pos++;
  return true;
});

// GFM matches labels without regard to case and omits notes reached only from unused notes.
markdown.core.ruler.before('inline', 'footnote_labels', ({ env, tokens }) => {
  if (!env.footnotes) return;
  const labels = new Set<string>();
  for (const token of tokens) {
    if (token.type === 'footnote_reference_open')
      labels.add(String(token.meta?.label).toLowerCase());
  }
  env.footnoteLabels = labels;
});

markdown.inline.ruler.before('link', 'footnote_call', (state, silent) => {
  if (!(state.env.footnoteLabels instanceof Set) || !state.src.startsWith('[^', state.pos))
    return false;
  const call = /^\[\^([^\s[\]]+)\]/.exec(state.src.slice(state.pos, state.posMax));
  const label = call?.[1]?.toLowerCase();
  if (!call || !label || !state.env.footnoteLabels.has(label)) return false;
  if (!silent) state.push('footnote_ref', '', 0).content = label;
  state.pos += call[0].length;
  return true;
});

function visibleBlocks(blocks: Token[]) {
  const notes = new Map<string, Token[]>();
  const body: Token[] = [];
  const stack = [body];
  for (const block of blocks) {
    if (block.type === 'footnote_reference_open') {
      const label = String(block.meta?.label).toLowerCase();
      const note: Token[] = [];
      if (!notes.has(label)) notes.set(label, note);
      stack.push(note);
    } else if (block.type === 'footnote_reference_close') stack.pop();
    else stack.at(-1)!.push(block);
  }
  for (const block of body) {
    for (const token of block.children ?? []) {
      if (token.type !== 'footnote_ref') continue;
      const note = notes.get(token.content);
      if (!note) continue;
      notes.delete(token.content);
      for (const child of note) body.push(child);
    }
  }
  return body;
}

// The desktop keeps character references inside bare URLs only when the scheme is literal.
markdown.inline.ruler2.push('bare_url_text', ({ src, tokens }) => {
  if (!/[&*_|\\]/.test(src)) return;
  let urlLevel: number | undefined;
  for (const token of tokens) {
    if (token.type === 'text') {
      for (const match of token.content.matchAll(URL_BOUNDARIES)) {
        urlLevel = match[1] ? token.level : undefined;
      }
    } else if (token.type === 'text_special') {
      if (
        urlLevel !== undefined &&
        (token.info === 'entity' || token.markup.search(URL_ESCAPE) === 0)
      )
        token.content = token.markup;
    } else if (
      urlLevel !== undefined &&
      token.level >= urlLevel &&
      (token.tag === 'em' || token.tag === 'strong')
    ) {
      token.type = token.nesting < 0 ? 'url_close' : 'text';
      token.content = token.markup;
    } else urlLevel = undefined;
  }
});

function* htmlLinks(html: string, inAnchor: boolean) {
  if (!/<\/?a(?:\s|>)/i.test(html)) return inAnchor;
  const nodes = parseFragment(inAnchor ? '<a>' + html : html, {
    sourceCodeLocationInfo: true,
  }).childNodes;
  let open = false;
  let lastAnchor = -1;
  while (nodes.length) {
    const node = nodes.pop()!;
    if (!('tagName' in node)) continue;
    if (node.tagName === 'a') {
      const location = node.sourceCodeLocation;
      if (location && location.startOffset > lastAnchor) {
        lastAnchor = location.startOffset;
        open = !location.endTag;
      }
      const url = node.attrs.find((attr) => attr.name === 'href')?.value.trim();
      if (url) yield { url };
    }
    for (const child of node.childNodes) nodes.push(child);
  }
  return open;
}

function shortenContainers(lines: string[], start: number, end: number) {
  let indent = '';
  for (let i = start; i < end; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    let shared = 0;
    while (shared < indent.length && line[shared] === indent[shared]) shared++;
    indent = indent.slice(0, shared);
    if (!indent) {
      const prefix = /^[ \t]*(?:[ \t]{0,3}(>[ \t]?|(?:[-+*]|\d{1,9}[.)])[ \t]))+/.exec(line);
      if (!prefix || prefix[0].length < markdown.options.maxNesting / 2) continue;
      indent = prefix[0].slice(0, -prefix[1]!.length).replace(/[^>\t]/g, ' ');
    }
    lines[i] = line.slice(indent.length);
  }
}

// At its nesting limit markdown-it omits the block and can skip later list items too.
markdown.core.ruler.after('block', 'nested_reply_blocks', (state) => {
  let remaining = 8 * MAX_REPLY_LENGTH;
  while (remaining > 0) {
    let lines: string[] | undefined;
    for (const block of state.tokens) {
      if (
        block.level === markdown.options.maxNesting - 1 &&
        block.map &&
        (block.type === 'blockquote_open' ||
          block.type === 'list_item_open' ||
          block.type.endsWith('_list_open'))
      ) {
        lines ??= state.src.split('\n');
        shortenContainers(lines, block.map[0], block.map[1]);
      }
    }
    if (!lines) return;
    const shorter = lines.join('\n');
    if (shorter.length >= state.src.length || shorter.length > remaining) return;
    remaining -= shorter.length;
    state.src = shorter;
    state.env = {};
    state.tokens = [];
    markdown.block.parse(shorter, markdown, state.env, state.tokens);
  }
});

function* webLinks(
  text: string,
): Generator<{ url: string; punctuated?: string; rendered?: string }> {
  let blocks;
  try {
    blocks = markdown.parse(text, {});
    if (text.includes('[^')) blocks = visibleBlocks(blocks);
  } catch {
    // A parser failure must not discard the other reminders for this turn.
    return;
  }
  let inTable = false;
  let inAnchor = false;
  for (const block of blocks) {
    if (block.type === 'table_open') inTable = true;
    if (block.type === 'table_close') inTable = false;
    if (block.type === 'html_block') inAnchor = yield* htmlLinks(block.content, inAnchor);
    let inLabel = false;
    const children = block.children ?? [];
    for (let i = 0; i < children.length; i++) {
      const token = children[i]!;
      if (token.type === 'link_open' || token.type === 'image') {
        const url = token.attrGet(token.type === 'image' ? 'src' : 'href');
        if (typeof url === 'string') yield { url };
        if (token.type === 'link_open') {
          inLabel = true;
          inAnchor = false;
        }
      } else if (token.type === 'html_inline') {
        inAnchor = yield* htmlLinks(token.content, inAnchor);
        if (/^<\/?a(?:\s|>)/i.test(token.content)) inLabel = inAnchor;
      } else if (token.type === 'link_close') inLabel = false;
      else if (!inLabel && !inAnchor && token.type === 'code_inline' && !/\s/.test(token.content)) {
        const address = ADDRESS.exec(token.content);
        if (address?.index === 0 && !address.groups?.email)
          yield { url: address.groups?.www ? 'http://' + token.content : token.content };
      } else if (!inLabel && token.type === 'text') {
        // The table rule removes the escape from each pipe left inside a cell.
        const content = (part: Token) =>
          inTable ? part.content.replaceAll('|', '\\|') : part.content;
        let text = content(token);
        let closingLengths: Map<number, number> | undefined;
        while (children[i + 1]?.type === 'url_close') {
          const marker = children[++i]!.markup;
          closingLengths ??= new Map();
          const length = (closingLengths.get(text.length) ?? 0) + marker.length;
          text += marker;
          closingLengths.set(text.length, length);
          if (children[i + 1]?.type === 'text') text += content(children[++i]!);
        }
        yield* proseLinks(text, closingLengths);
      }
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
  if (!text || text.length > MAX_REPLY_LENGTH || !/http|www|&#/i.test(text)) return false;
  const below = store.descendantsOf(sessionId).map((child) => child.id);
  const listed = new Set<string>();
  for (const { url } of store.artifactsOf([sessionId, ...below])) {
    if (url) listed.add(normalizedUrl(url) ?? url);
  }
  for (const { url: link, punctuated, rendered } of webLinks(text)) {
    if (!/^https?:\/\//i.test(link)) continue;
    const url = normalizedUrl(link);
    if (!url || listed.has(url)) continue;
    if (rendered && listed.has(normalizedUrl(rendered) ?? rendered)) continue;
    if (punctuated && listedWithPunctuation(listed, url, punctuated)) continue;
    return true;
  }
  return false;
}
