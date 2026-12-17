import { useEffect, useRef, useState } from 'react';
import type { Artifact } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { Badge } from '../../components/Badge.tsx';
import { Chip } from '../../components/Chip.tsx';
import { useArrowList } from '../../keys/useArrowList.ts';
import {
  availableFilters,
  filterArtifacts,
  filterLabels,
  prBadges,
  type ArtifactFilter,
} from './artifacts.ts';
import styles from './Overview.module.css';

const kindLabel: Record<Artifact['kind'], string> = {
  pr: 'PR',
  issue: 'Issue',
  claude: 'Artifact',
  file: 'File',
  other: 'Link',
};

function open(artifact: Artifact): void {
  if (artifact.url) void bridge().openUrl(artifact.url);
  else if (artifact.path) void bridge().openPath(artifact.path);
}

/** A request to show an artifact, with a new nonce for each request. */
export interface ArtifactFocus {
  id: number;
  nonce: number;
}

/** Remembers the chosen filter, for every session and the next start. */
const FILTER = 'sessionhub.artifactFilter';

function readFilter(): ArtifactFilter {
  const stored = localStorage.getItem(FILTER);
  return stored && stored in filterLabels ? (stored as ArtifactFilter) : 'all';
}

/**
 * Pull requests, issues, documents and other results of the session, with filters. A session
 * without the kind of the chosen filter shows all, and keeps the choice for the next one.
 */
export function Artifacts({
  artifacts,
  onOpenThreads,
  focus = null,
}: {
  artifacts: Artifact[];
  onOpenThreads: (prUrl: string) => void;
  /** An artifact to show and focus, such as one that a phase links to. */
  focus?: ArtifactFocus | null;
}) {
  const [filter, setFilter] = useState<ArtifactFilter>(readFilter);
  const choose = (next: ArtifactFilter) => {
    setFilter(next);
    localStorage.setItem(FILTER, next);
  };
  const filters = availableFilters(artifacts);
  const active = filters.includes(filter) ? filter : 'all';
  const shown = filterArtifacts(artifacts, active);
  // A filter that hides the artifact gives way for this view, and stays the stored choice.
  const [handled, setHandled] = useState<number | null>(null);
  if (focus && focus.nonce !== handled) {
    setHandled(focus.nonce);
    if (!shown.some((artifact) => artifact.id === focus.id)) setFilter('all');
  }
  const list = useRef<HTMLUListElement>(null);
  // Down and Up move between the links of the artifacts and their thread buttons.
  useArrowList(list, { items: '[data-artifact-link]' });
  useEffect(() => {
    if (!focus) return;
    const link = list.current?.querySelector<HTMLElement>(`[data-artifact="${focus.id}"] a`);
    link?.scrollIntoView?.({ block: 'nearest' });
    link?.focus();
  }, [focus]);

  return (
    <>
      {artifacts.length === 0 ? (
        <p className={styles.empty}>
          The pull requests, issues and documents of the session appear here.
        </p>
      ) : (
        <>
          {filters.length > 2 && (
            <div className={styles.chips}>
              {filters.map((item) => (
                <Chip key={item} pressed={item === active} onClick={() => choose(item)}>
                  {filterLabels[item]}
                </Chip>
              ))}
            </div>
          )}
          <ul ref={list} className={styles.artifacts}>
            {shown.map((artifact) => (
              <li key={artifact.id} className={styles.artifact} data-artifact={artifact.id}>
                <span className={styles.kind}>{kindLabel[artifact.kind]}</span>
                <div className={styles.artifactMain}>
                  <a
                    href={artifact.url ?? '#'}
                    data-artifact-link
                    onClick={(event) => {
                      event.preventDefault();
                      open(artifact);
                    }}
                  >
                    {artifact.title}
                  </a>
                  {artifact.savedCopy && <span className={styles.muted}> · saved copy</span>}
                  {artifact.pr && (
                    <div className={styles.badges}>
                      {prBadges(artifact.pr).map((badge) =>
                        badge.opensThreads && artifact.url ? (
                          <button
                            key={badge.text}
                            type="button"
                            className={styles.badgeButton}
                            data-artifact-link
                            onClick={() => onOpenThreads(artifact.url!)}
                          >
                            <Badge tone={badge.tone}>{badge.text}</Badge>
                          </button>
                        ) : (
                          <Badge
                            key={badge.text}
                            tone={badge.tone}
                            {...(badge.title ? { title: badge.title } : {})}
                          >
                            {badge.text}
                          </Badge>
                        ),
                      )}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
