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

/** Pull requests, issues, documents and other results of the session, with filters. */
export function Artifacts({
  artifacts,
  onOpenThreads,
}: {
  artifacts: Artifact[];
  onOpenThreads: (prUrl: string) => void;
}) {
  const [filter, setFilter] = useState<ArtifactFilter>('all');
  const filters = availableFilters(artifacts);
  const shown = filterArtifacts(artifacts, filters.includes(filter) ? filter : 'all');

  return (
    <section className={styles.card} aria-label="Artifacts">
      <h2 className={styles.heading}>Artifacts</h2>
      {artifacts.length === 0 ? (
        <p className={styles.empty}>
          The pull requests, issues and documents of the session appear here.
        </p>
      ) : (
        <>
          {filters.length > 2 && (
            <div className={styles.chips}>
              {filters.map((item) => (
                <Chip key={item} pressed={item === filter} onClick={() => setFilter(item)}>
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
    </section>
  );
}
