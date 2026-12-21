import { hostLinks, parseItemLink, pullRequestUrlsIn } from '../hosts/links.ts';

type ItemKind = 'pr' | 'issue';

interface FoundLink {
  kind: ItemKind | 'claude';
  url: string;
  title: string;
}

export function findClaudeArtifacts(values: unknown[]): FoundLink[] {
  const text = values.map((value) => flattenToText(value)).join('\n');
  const urls = new Set(text.match(/https:\/\/claude\.ai\/artifact\/[a-zA-Z0-9_-]+/g));
  return [...urls].map((url) => ({ kind: 'claude', url, title: 'Claude artifact' }));
}

/** Makes one searchable string of a tool's input and output. */
function flattenToText(value: unknown, depth = 0): string {
  if (depth > 6 || value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => flattenToText(item, depth + 1)).join('\n');
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>)
      .map((item) => flattenToText(item, depth + 1))
      .join('\n');
  }
  return '';
}

function bareLink(text: string, kind: ItemKind): boolean {
  return hostLinks.some((host) => {
    const pattern = kind === 'pr' ? host.pullRequestLink : host.issueLink;
    return new RegExp(`^${pattern.source}$`).test(text);
  });
}

/** Only read the created item's own URL. Its body can link to unrelated issues. */
function createdUrlIn(value: unknown, kind: ItemKind, depth = 0): string | null {
  if (depth > 4 || value === null || value === undefined) return null;
  if (typeof value === 'string') {
    if (bareLink(value.trim(), kind)) return value.trim();
    try {
      return createdUrlIn(JSON.parse(value), kind, depth + 1);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const url = createdUrlIn(item?.text ?? item, kind, depth + 1);
      if (url) return url;
    }
    return null;
  }
  if (typeof value !== 'object') return null;
  const fields = value as Record<string, unknown>;
  if (fields.isError) return null;
  for (const key of ['html_url', 'url']) {
    const url = fields[key];
    if (typeof url === 'string' && parseItemLink(url)?.kind === kind) return url;
  }
  return createdUrlIn(fields.structuredContent ?? fields.content ?? fields.stdout, kind, depth + 1);
}

function postedItem(segment: string): ItemKind | null {
  if (!/^\s*(?:\w+=\S*\s+)*gh\s+api\b/.test(segment)) return null;
  const endpoint = segment.match(/\brepos\/[\w.-]+\/[\w.-]+\/(pulls|issues)\/?(?=['"\s]|$)/)?.[1];
  if (!endpoint) return null;
  const method = segment.match(/(?:-X|--method)[\s=]*['"]?(\w+)/i)?.[1];
  // gh api sends a POST when the command gives fields, unless it names another method.
  const posts = method
    ? method.toUpperCase() === 'POST'
    : /\s(?:-f|-F|--field|--raw-field|--input)\b/.test(segment);
  if (!posts) return null;
  return endpoint === 'pulls' ? 'pr' : 'issue';
}

function shellSegments(command: string): string[] {
  return command
    .replace(/<<-?[ \t]*['"]?(\w+)['"]?([^\n]*)\n[\s\S]*?^\t*\1[ \t]*$/gm, '$2')
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (value) => value.replace(/[;|&\n]/g, ' '))
    .split(/\|\||&&|[;|\n]/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

const createPr = /^(?:\w+=\S*\s+)*gh\s+pr\s+create\b/;
const createIssue = /^(?:\w+=\S*\s+)*gh\s+issue\s+create\b/;

function shellPullRequest(segments: string[], text: string, response: unknown): string | null {
  const index = segments.findIndex((segment) => createPr.test(segment));
  if (index === -1)
    return segments.some((segment) => postedItem(segment) === 'pr')
      ? createdUrlIn(response, 'pr')
      : null;
  // gh prints the new URL on its own line.
  const bare =
    index === 0 &&
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => bareLink(line, 'pr'));
  if (bare) return bare;
  const urls = new Set(pullRequestUrlsIn(text));
  return urls.size === 1 ? [...urls][0]! : null;
}

function shellIssue(segments: string[], text: string, response: unknown): string | null {
  // Hooks give us one output for the whole command. A query can print a valid
  // issue URL even when creation fails.
  const commands = segments.filter(
    (segment) => !/^(?:cd\s+|set\s+-|cat\s*>)/.test(segment) && !createPr.test(segment),
  );
  const [first, filter] = commands;
  if (!first || commands.length > 2) return null;
  if (createIssue.test(first)) {
    if (filter) return null;
    const urls = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => bareLink(line, 'issue'));
    return urls.length === 1 ? urls[0]! : null;
  }
  if (postedItem(first) !== 'issue') return null;
  if (filter && !/^jq\s+(?:-r\s+)?['"]?\.html_url['"]?$/.test(filter)) return null;
  if (
    /\s(?:--template|-t|--jq|-q)\b/.test(first) &&
    !/\s(?:--jq|-q)[=\s]+['"]?\.html_url['"]?(?:\s|$)/.test(first)
  )
    return null;
  return createdUrlIn(response, 'issue');
}

/** Items opened by the call, excluding results we cannot attribute to creation. */
export function createdItems(
  tool: string | undefined,
  input: unknown,
  response: unknown,
): FoundLink[] {
  const args = input as { command?: unknown; cmd?: unknown; method?: unknown } | null;
  const result = response as {
    exit_code?: unknown;
    output?: unknown;
    stdout?: unknown;
    isError?: unknown;
  } | null;
  if (result?.isError || (typeof result?.exit_code === 'number' && result.exit_code !== 0))
    return [];
  const command = tool === 'Bash' ? args?.command : tool === 'exec_command' ? args?.cmd : undefined;
  const urls: (string | null)[] = [];
  if (typeof command === 'string') {
    if (!/\bgh\s+(?:api|pr|issue)\b/.test(command)) return [];
    const segments = shellSegments(command);
    const output = result?.output ?? response;
    const text = typeof result?.stdout === 'string' ? result.stdout : flattenToText(output);
    urls.push(shellPullRequest(segments, text, output), shellIssue(segments, text, output));
  } else if (/^mcp__.+__create_pull_request$/.test(tool ?? '')) {
    urls.push(createdUrlIn(response, 'pr'));
  } else if (
    /^mcp__.+__(?:github[_.])?create_issue$/.test(tool ?? '') ||
    (/^mcp__.+__issue_write$/.test(tool ?? '') && args?.method === 'create')
  ) {
    urls.push(createdUrlIn(response, 'issue'));
  }
  return urls.flatMap((url) => {
    if (!url) return [];
    const ref = parseItemLink(url);
    return ref?.kind ? [{ kind: ref.kind, url, title: `${ref.repo} #${ref.number}` }] : [];
  });
}
