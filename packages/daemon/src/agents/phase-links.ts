import { createHash } from 'node:crypto';
import { basename, resolve, win32 } from 'node:path';
import {
  isWindowsPath,
  sessionPathKey,
  type Artifact,
  type DoneItem,
  type Phase,
  type PhaseLink,
} from '@sessionhub/protocol';
import { parseItemLink } from '../hosts/links.ts';

export function savedCopySuffix(path: string): string {
  const source = createHash('sha256').update(path).digest('hex').slice(0, 12);
  return `${source}-${basename(path)}`;
}

export function resolveOverviewLinks(
  cwd: string,
  phases: Phase[],
  delivered: DoneItem[],
  artifacts: Artifact[],
  requested: number[],
): void {
  const windows = isWindowsPath(cwd);
  const hasCopies = artifacts.some((a) => a.savedCopy && a.path);
  if (!windows && !hasCopies) return;
  const steps = phases.flatMap((phase) => [phase, ...(phase.items ?? [])]);
  for (const step of [...steps, ...delivered]) {
    const links = step.links;
    if (!links) continue;
    for (const [index, link] of links.entries()) {
      if (link.kind !== 'file') continue;
      if (windows && /^[a-z]:(?![\\/])/i.test(link.path)) link.path = win32.resolve(cwd, link.path);
      if (!hasCopies) continue;
      const path = resolve(cwd, link.path);
      const suffix = savedCopySuffix(path);
      const target = sessionPathKey(cwd, path);
      const matches = artifacts.filter(
        (a) =>
          a.kind === 'file' &&
          a.path &&
          (a.savedCopy
            ? basename(a.path) === `${a.sessionId}-${suffix}`
            : sessionPathKey(cwd, a.path) === target),
      );
      const shared = matches.find((a) => requested.includes(a.id)) ?? matches[0];
      if (shared?.savedCopy) links[index] = { kind: 'artifact', artifactId: shared.id };
    }
  }
}

/**
 * A link that report_status took as text: a pull request or an issue of a known code host,
 * an artifact of the session by its URL or path, another web page, or else a file path.
 */
export function readPhaseLink(text: string, artifacts: Artifact[]): PhaseLink {
  if (/^https?:\/\//i.test(text)) {
    const item = parseItemLink(text);
    // A link of unknown kind, such as an issue link that can lead to a pull request, reads as an issue.
    if (item) return { kind: item.kind === 'pr' ? 'pr' : 'issue', url: text, number: item.number };
    const artifact = artifacts.find((candidate) => candidate.url === text);
    return artifact ? { kind: 'artifact', artifactId: artifact.id } : { kind: 'web', url: text };
  }
  const artifact = artifacts.find((candidate) => candidate.path === text);
  return artifact ? { kind: 'artifact', artifactId: artifact.id } : { kind: 'file', path: text };
}

/** A link as read_status gives it, or null for an artifact that the session no longer has. */
export function phaseLinkText(link: PhaseLink, artifacts: Artifact[]): string | null {
  switch (link.kind) {
    case 'pr':
    case 'issue':
    case 'web':
      return link.url;
    case 'file':
      return link.path;
    case 'artifact': {
      const artifact = artifacts.find((candidate) => candidate.id === link.artifactId);
      return artifact?.url ?? artifact?.path ?? null;
    }
  }
}
