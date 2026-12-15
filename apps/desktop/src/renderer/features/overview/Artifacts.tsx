import { useState } from 'react';
import type { Artifact } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { Badge } from '../../components/Badge.tsx';
import { Chip } from '../../components/Chip.tsx';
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
}: {
  artifacts: Artifact[];
  onOpenThreads: (prUrl: string) => void;
}) {
  const [filter, setFilter] = useState<ArtifactFilter>(readFilter);
  const choose = (next: ArtifactFilter) => {
    setFilter(next);
    localStorage.setItem(FILTER, next);
  };
  const filters = availableFilters(artifacts);
  const active = filters.includes(filter) ? filter : 'all';
  const shown = filterArtifacts(artifacts, active);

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
          <ul className={styles.artifacts}>
            {shown.map((artifact) => (
              <li key={artifact.id} className={styles.artifact}>
                <span className={styles.kind}>{kindLabel[artifact.kind]}</span>
                <div className={styles.artifactMain}>
                  <a
                    href={artifact.url ?? '#'}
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
