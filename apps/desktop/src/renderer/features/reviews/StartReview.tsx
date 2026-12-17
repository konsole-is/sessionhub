import { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ReviewCandidate, Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys, useReviewCandidates } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { plural } from '../../components/format.ts';
import styles from './StartReview.module.css';

/** The left column picks either the pull requests that ask for the owner, or one repository. */
type Source = { kind: 'requested' } | { kind: 'repository'; slug: string };

const keyOf = (pullRequest: ReviewCandidate) => `${pullRequest.slug}#${pullRequest.number}`;

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/**
 * The picker that starts a review session: a repository, or the pull requests that ask for a
 * review from the owner, then one pull request, then Start review. A pull request of a
 * repository without a clone on this machine cannot start. `onStarted` gets the session of the
 * review, which can be one that already ran for the same pull request.
 */
export function StartReview({
  onClose,
  onStarted,
}: {
  onClose: () => void;
  onStarted: (session: Session) => void;
}) {
  const candidates = useReviewCandidates();
  const queryClient = useQueryClient();
  const start = useAction();
  const descriptionId = useId();
  const [chosenSource, setChosenSource] = useState<Source | null>(null);
  const [pickedKey, setPickedKey] = useState<string | null>(null);

  const repositories = candidates.data?.repositories ?? [];
  const pullRequests = candidates.data?.pullRequests ?? [];
  const requested = pullRequests.filter((pullRequest) => pullRequest.reviewRequested);
  const firstRepository = repositories[0];
  const source: Source | null =
    chosenSource ??
    (requested.length > 0 || !firstRepository
      ? { kind: 'requested' }
      : { kind: 'repository', slug: firstRepository.slug });
  const shown =
    source?.kind === 'repository'
      ? pullRequests.filter((pullRequest) => pullRequest.slug === source.slug)
      : requested;
  const picked = shown.find(
    (pullRequest) => keyOf(pullRequest) === pickedKey && pullRequest.repoPath !== null,
  );

  const choose = (next: Source) => {
    setChosenSource(next);
    setPickedKey(null);
  };
  const begin = () => {
    if (!picked?.repoPath) return;
    const repo = picked.repoPath;
    void start
      .run(async () => {
        const session = await request('reviews.start', { repo, number: picked.number });
        // The daemon's change notice comes later, so the sidebar gets the session now.
        if (queryClient.getQueryData(keys.sessions) === undefined)
          void queryClient.invalidateQueries({ queryKey: keys.sessions });
        else
          queryClient.setQueryData<Session[]>(keys.sessions, (list = []) =>
            list.some((item) => item.id === session.id) ? list : [...list, session],
          );
        onStarted(session);
      })
      .then((ok) => ok && onClose());
  };

  const emptyText =
    source?.kind === 'repository'
      ? `No open pull requests in ${source.slug}.`
      : 'No pull request asks for your review.';

  return (
    <Dialog
      label="Start a review"
      describedBy={descriptionId}
      onClose={onClose}
      busy={start.busy}
      width={900}
    >
      <div className={styles.picker}>
        <header className={styles.header}>
          <h2 className={styles.title}>Start a review</h2>
          <p id={descriptionId} className={styles.description}>
            Pick a repository, then a pull request. sessionhub starts a review session for it and
            opens the review view.
          </p>
        </header>
        <div className={styles.columns}>
          <ul className={styles.sources} aria-label="Repositories">
            <li>
              <button
                type="button"
                className={styles.row}
                aria-pressed={source?.kind === 'requested'}
                onClick={() => choose({ kind: 'requested' })}
              >
                <span className={styles.name}>Requested from you</span>
                <span className={styles.meta}>{plural(requested.length, 'pull request')}</span>
              </button>
            </li>
            {repositories.map((repository) => (
              <li key={repository.slug}>
                <button
                  type="button"
                  className={styles.row}
                  aria-pressed={source?.kind === 'repository' && source.slug === repository.slug}
                  onClick={() => choose({ kind: 'repository', slug: repository.slug })}
                >
                  <span className={styles.name}>{repository.name}</span>
                  <span className={styles.meta}>
                    {plural(
                      pullRequests.filter((pullRequest) => pullRequest.slug === repository.slug)
                        .length,
                      'open pull request',
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className={styles.pullRequests}>
            {candidates.isPending ? (
              <p className={styles.empty}>Loading the pull requests</p>
            ) : shown.length === 0 ? (
              <p className={styles.empty}>{emptyText}</p>
            ) : null}
            <ul aria-label="Pull requests">
              {shown.map((pullRequest) => (
                <li key={keyOf(pullRequest)}>
                  <PullRequestRow
                    pullRequest={pullRequest}
                    showSlug={source?.kind === 'requested'}
                    picked={picked !== undefined && keyOf(picked) === keyOf(pullRequest)}
                    onPick={() => setPickedKey(keyOf(pullRequest))}
                  />
                </li>
              ))}
            </ul>
          </div>
        </div>
        <footer className={styles.footer}>
          <div className={styles.status}>
            <span className={styles.summary}>
              {picked
                ? `Review #${picked.number} in ${picked.slug}: a new review session in a worktree, listed under Reviews.`
                : 'Pick a pull request to review.'}
            </span>
            <ErrorText error={candidates.error ? messageOf(candidates.error) : null} />
            <ErrorText error={candidates.data?.error ?? null} />
            <ErrorText error={start.error} />
          </div>
          <Button
            variant="primary"
            disabled={!picked}
            aria-disabled={start.busy}
            onClick={() => !start.busy && begin()}
          >
            Start review
          </Button>
        </footer>
      </div>
    </Dialog>
  );
}

function PullRequestRow({
  pullRequest,
  showSlug,
  picked,
  onPick,
}: {
  pullRequest: ReviewCandidate;
  /** Whether the row names its repository, for a list of more than one repository. */
  showSlug: boolean;
  picked: boolean;
  onPick: () => void;
}) {
  const cloned = pullRequest.repoPath !== null;
  const meta = [
    ...(showSlug ? [pullRequest.slug] : []),
    `${pullRequest.headRefName} → ${pullRequest.baseRefName}`,
    `by ${pullRequest.author}`,
    ...(pullRequest.draft ? ['draft'] : []),
  ].join(' · ');
  return (
    <button
      type="button"
      className={styles.row}
      aria-pressed={picked}
      disabled={!cloned}
      onClick={onPick}
    >
      <span className={styles.line}>
        <span className={styles.name} data-title>
          #{pullRequest.number} {pullRequest.title}
        </span>
        {pullRequest.reviewRequested && <Badge tone="attention">Asked of you</Badge>}
      </span>
      <span className={`${styles.meta} ${styles.mono}`}>{meta}</span>
      {!cloned && (
        <span className={styles.hint}>Clone {pullRequest.slug} on this machine to review it</span>
      )}
    </button>
  );
}
