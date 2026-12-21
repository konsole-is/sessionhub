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

function shellUrl(command: string, response: unknown): string | null {
  const segments = command.split(/\|\||&&|[;|\n]/).filter((segment) => segment.trim());
  for (const [index, segment] of segments.entries()) {
    const posted = postedItem(segment);
    const create = segment.match(/^\s*(?:\w+=\S*\s+)*gh\s+(pr|issue)\s+create\b/)?.[1];
    // Hooks give us one output for the whole command. A previous query can print
    // a valid issue URL even when creation fails.
    if (
      (posted === 'issue' || create === 'issue') &&
      segments.slice(0, index).some((part) => !/^\s*cd\s+/.test(part))
    )
      return null;
    if (posted) return createdUrlIn(response, posted);
    if (!create) continue;
    const stdout = (response as { stdout?: unknown } | null)?.stdout;
    const text = typeof stdout === 'string' ? stdout : flattenToText(response);
    // gh prints the new URL on its own line.
    const lines = text.split('\n').map((line) => line.trim());
    if (create === 'issue') {
      const urls = lines.filter((line) => bareLink(line, 'issue'));
      return urls.length === 1 ? urls[0]! : null;
    }
    const bare = index === 0 && lines.find((line) => bareLink(line, 'pr'));
    if (bare) return bare;
    const urls = new Set(pullRequestUrlsIn(text));
    return urls.size === 1 ? [...urls][0]! : null;
  }
  return null;
}

/** The item a GitHub creation call opened, or null when the result does not identify one. */
export function createdItem(
  tool: string | undefined,
  input: unknown,
  response: unknown,
): FoundLink | null {
  const args = input as { command?: unknown; cmd?: unknown; method?: unknown } | null;
  const result = response as { exit_code?: unknown; output?: unknown; isError?: unknown } | null;
  if (result?.isError || (typeof result?.exit_code === 'number' && result.exit_code !== 0))
    return null;
  let url: string | null = null;
  if (tool === 'Bash' && typeof args?.command === 'string') {
    url = shellUrl(args.command, response);
  } else if (tool === 'exec_command' && typeof args?.cmd === 'string') {
    url = shellUrl(args.cmd, result?.output ?? response);
  } else if (/^mcp__.+__create_pull_request$/.test(tool ?? '')) {
    url = createdUrlIn(response, 'pr');
  } else if (
    /^mcp__.+__(?:github[_.])?create_issue$/.test(tool ?? '') ||
    (/^mcp__.+__issue_write$/.test(tool ?? '') && args?.method === 'create')
  ) {
    url = createdUrlIn(response, 'issue');
  }
  if (!url) return null;
  const ref = parseItemLink(url);
  return ref?.kind ? { kind: ref.kind, url, title: `${ref.repo} #${ref.number}` } : null;
}
