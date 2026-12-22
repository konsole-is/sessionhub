import { parseArgs } from 'node:util';
import { bashCommands } from '@sessionhub/protocol';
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
    const body = value
      .trim()
      .replace(/^HTTP\/[\d.]+ 201\b.*?\r?\n\r?\n/s, '')
      .trim();
    if (bareLink(body, kind)) return body;
    try {
      return createdUrlIn(JSON.parse(body), kind, depth + 1);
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

function apiCreation(args: string[]) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        method: { type: 'string', short: 'X' },
        field: { type: 'string', short: 'F' },
        'raw-field': { type: 'string', short: 'f' },
        input: { type: 'string' },
        jq: { type: 'string', short: 'q' },
        template: { type: 'string', short: 't' },
        header: { type: 'string', short: 'H' },
        hostname: { type: 'string' },
        cache: { type: 'string' },
        preview: { type: 'string', short: 'p' },
        include: { type: 'boolean', short: 'i' },
        verbose: { type: 'boolean' },
      },
    });
  } catch {
    return null;
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1 || (values.jq && values.jq !== '.html_url')) return null;
  if (values.template && !/^\{\{\s*\.html_url\s*\}\}$/.test(values.template.trim())) return null;
  // gh api sends a POST when the command gives fields, unless it names another method.
  const fields = values.field ?? values['raw-field'] ?? values.input;
  if (values.method ? values.method.toUpperCase() !== 'POST' : !fields) return null;
  const path = positionals[0]!
    .replace(/^https:\/\/api\.github\.com\//i, '')
    .match(/^\/?repos\/(?:[\w.-]+|\{owner\})\/(?:[\w.-]+|\{repo\})\/(pulls|issues)\/?$/);
  if (!path) return null;
  return path[1] === 'pulls' ? 'post-pr' : 'post-issue';
}

function operation(words: string[]) {
  let i = 0;
  while (/^\w+=/.test(words[i] ?? '')) i++;
  if (i === words.length) return 'setup';
  const program = words[i++]!;
  if (['cd', ':', 'true', 'false', 'test', '[', '[['].includes(program)) return 'setup';
  if (program === 'set' && words[i]?.startsWith('-')) return 'setup';
  if (program === 'export' && i < words.length && words.slice(i).every((arg) => /^\w+=/.test(arg)))
    return 'setup';
  if (program === 'jq' && ['-r .html_url', '.html_url'].includes(words.slice(i).join(' ')))
    return 'html-url';
  if (program !== 'gh') return null;
  const skipRepo = () => {
    if (words[i] === '-R' || words[i] === '--repo') i += 2;
    else if (/^(?:-R.+|--repo=)/.test(words[i] ?? '')) i++;
  };
  skipRepo();
  const verb = words[i++];
  if (verb === 'api') return apiCreation(words.slice(i));
  skipRepo();
  return (verb === 'pr' || verb === 'issue') && words[i] === 'create' ? verb : null;
}

function compoundUrls(creations: string[], lines: string[]) {
  const bare: Record<ItemKind, string[]> = { issue: [], pr: [] };
  const rest: string[] = [];
  for (const line of lines) {
    if (bareLink(line, 'issue')) bare.issue.push(line);
    else if (bareLink(line, 'pr')) bare.pr.push(line);
    else rest.push(line);
  }
  const responses = rest.join('\n').split(/(?<=[}"])\n+(?=[{"]|HTTP\/)/u);
  return (['issue', 'pr'] as const).flatMap((kind) => {
    const cli = creations.filter((action) => action === kind).length;
    const api = creations.filter((action) => action === `post-${kind}`).length;
    const urls = bare[kind];
    if (urls.length < cli) return [];
    if (api) {
      for (const response of responses) {
        const url = createdUrlIn(response, kind);
        if (url) urls.push(url);
      }
    }
    return urls.length === cli + api ? urls : [];
  });
}

function shellUrls(command: string, response: unknown, stdout: unknown, failed: boolean) {
  const script = command
    .replace(/(<<-?[ \t]*['"]?([\w-]+)(?![\w-])[^\n]*)\n[\s\S]*?^\t*\2[ \t]*$/gm, '$1')
    .replace(/^[ \t]*cat[ \t]*>[^;|&\n]+/gm, '');
  const commands = bashCommands(script).map((part) => ({ ...part, action: operation(part.words) }));
  const actions = commands.map(({ action, separator, redirects }, index) => {
    if (action === 'html-url') return commands[index - 1]?.separator === '|' ? action : null;
    if (action === 'setup' || !action) return action;
    const next = commands[index + 1];
    // A fallback can succeed and print an existing item's URL after creation fails.
    if (separator === '||' || redirects.some((r) => /^(?:1|&)?>/.test(r))) return null;
    // The exit code belongs to the whole script. A later command can fail after creation.
    if (failed && !(separator === '&&' && next)) return null;
    if (
      next?.action === 'html-url' &&
      (separator !== '|' || next.separator === '|' || next.redirects.some((r) => /^0?</.test(r)))
    )
      return null;
    if (separator === '|' && action !== 'pr' && next?.action !== 'html-url') return null;
    return action;
  });
  const urls: (string | null)[] = [];
  const text = typeof stdout === 'string' ? stdout : flattenToText(response);
  // gh prints the new URL on its own line.
  const lines = text.split('\n').map((line) => line.trim());
  // Hooks give us one output for the whole command. A query can print a valid
  // issue URL even when creation fails.
  const creations = actions.filter((action) => action !== 'setup' && action !== 'html-url');
  if (creations.length > 1 && creations.every((action) => action !== null))
    return compoundUrls(creations, lines);

  const pr = actions.indexOf('pr');
  if (pr !== -1) {
    const bare =
      actions.slice(0, pr).every((a) => a === 'setup') &&
      lines.find((line) => bareLink(line, 'pr'));
    if (bare) urls.push(bare);
    else if (!failed) {
      const links = new Set(pullRequestUrlsIn(text));
      if (links.size === 1) urls.push(...links);
    }
  } else if (actions.includes('post-pr')) urls.push(createdUrlIn(response, 'pr'));

  if (creations.length === 1 && creations[0] === 'issue') {
    const issues = lines.filter((line) => bareLink(line, 'issue'));
    if (issues.length === 1) urls.push(...issues);
  } else if (creations.length === 1 && creations[0] === 'post-issue') {
    urls.push(createdUrlIn(response, 'issue'));
  }
  return urls;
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
  if (result?.isError) return [];
  const failed = typeof result?.exit_code === 'number' && result.exit_code !== 0;
  const command = tool === 'Bash' ? args?.command : tool === 'exec_command' ? args?.cmd : undefined;
  const urls: (string | null)[] = [];
  if (typeof command === 'string') {
    if (!/\bgh\s/.test(command)) return [];
    urls.push(...shellUrls(command, result?.output ?? response, result?.stdout, failed));
  } else if (failed) return [];
  else if (/^mcp__.+__create_pull_request$/.test(tool ?? '')) {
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
