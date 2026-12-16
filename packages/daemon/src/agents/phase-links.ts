import type { Artifact, PhaseLink } from '@sessionhub/protocol';
import { parseItemLink } from '../hosts/links.ts';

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
