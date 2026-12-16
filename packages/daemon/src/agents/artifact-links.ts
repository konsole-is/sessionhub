import type { ArtifactKind } from '@sessionhub/protocol';
import { hostLinks } from '../hosts/links.ts';

export interface FoundLink {
  kind: ArtifactKind;
  url: string;
  title: string;
}

const patterns: Array<{
  kind: ArtifactKind;
  pattern: RegExp;
  title: (match: RegExpMatchArray) => string;
}> = [
  ...hostLinks.flatMap((host) => [
    {
      kind: 'pr' as const,
      pattern: new RegExp(host.pullRequestLink.source, 'g'),
      title: (match: RegExpMatchArray) => `${match[2]} #${match[3]}`,
    },
    {
      kind: 'issue' as const,
      pattern: new RegExp(host.issueLink.source, 'g'),
      title: (match: RegExpMatchArray) => `${match[2]} #${match[3]}`,
    },
  ]),
  {
    kind: 'claude',
    pattern: /https:\/\/claude\.ai\/artifact\/[\w-]+/g,
    title: () => 'Claude artifact',
  },
];

/** Finds links to pull requests, issues and Claude artifacts in tool output. */
export function findArtifactLinks(text: string): FoundLink[] {
  const found = new Map<string, FoundLink>();
  for (const { kind, pattern, title } of patterns) {
    for (const match of text.matchAll(pattern)) {
      const url = match[0];
      if (!found.has(url)) found.set(url, { kind, url, title: title(match) });
    }
  }
  return [...found.values()];
}

/** Makes one searchable string of a tool's input and output. */
export function flattenToText(value: unknown, depth = 0): string {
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
