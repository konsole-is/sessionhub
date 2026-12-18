import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ReviewCandidate, ReviewRepository, Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import {
  keys,
  useReviewPullRequests,
  useReviewRepositories,
  type ReviewSource,
} from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { LoadingDots } from '../../components/LoadingDots.tsx';
import launcher from '../launcher/Launcher.module.css';
import { filterPullRequests, isLink, matchRepositories } from './pickerFilter.ts';
import styles from './StartReview.module.css';

const REQUESTED = 'Requested from you';

/** How long a link must stay the same before the picker looks for its pull request. */
const LINK_SETTLE_MS = 300;

/** What the first step picked: a repository, or the pull requests that ask for the owner. */
type Choice = ReviewRepository | 'requested';

/** One row of the list. A row without `pick` cannot be picked. */
interface Row {
  key: string;
  content: ReactNode;
  pick?: () => void;
}

const nameOf = (choice: Choice) => (choice === 'requested' ? REQUESTED : choice.name);

function sourceOf(choice: Choice | null, query: string): ReviewSource | null {
  if (isLink(query)) return { kind: 'link', url: query.trim() };
  if (choice === null) return null;
  return choice === 'requested' ? { kind: 'requested' } : { kind: 'repository', path: choice.path };
}

/** Whether `value` stayed the same for `ms` milliseconds. */
function useSettled(value: string, ms: number): boolean {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled === value;
}

/**
 * The picker that starts a review session, in the style of the launcher: a repository, or the
 * pull requests that ask the owner for a review, then one pull request. The link of a pull
 * request in the field skips both steps. A pull request of a repository without a clone on this
 * machine cannot start. `onStarted` gets the session of the review, which can be one that
 * already ran for the same pull request.
 */
export function StartReview({
  onClose,
  onStarted,
}: {
  onClose: () => void;
  onStarted: (session: Session) => void;
}) {
  const listId = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const queryClient = useQueryClient();
  const start = useAction();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [query, setQuery] = useState('');
  // The key and not the position, so that a list that loads again keeps the marked row.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  /** The pull request of the last start, until the owner types or goes back. */
  const [starting, setStarting] = useState<ReviewCandidate | null>(null);

  const source = sourceOf(choice, query);
  const repositories = useReviewRepositories();
  const settled = useSettled(query, LINK_SETTLE_MS);
  const pullRequests = useReviewPullRequests(source, source?.kind !== 'link' || settled);
  const read = source ? pullRequests : repositories;
  const incomplete = source && pullRequests.data?.incomplete;
  // A new choice or a new filter leaves the failed start behind.
  const startError = starting && start.error;

  const search = (text: string) => {
    setQuery(text);
    setActiveKey(null);
    setStarting(null);
    // The mark is on the first row again, so that row must be in view.
    if (list.current) list.current.scrollTop = 0;
  };
  const choose = (next: Choice | null) => {
    setChoice(next);
    search('');
    field.current?.focus();
  };
  const begin = (pullRequest: ReviewCandidate, repo: string) => {
    if (start.busy) return;
    setStarting(pullRequest);
    void start
      .run(async () => {
        const session = await request('reviews.start', { repo, number: pullRequest.number });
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

  const repositoryRows = (): Row[] => {
    const requested = REQUESTED.toLowerCase().includes(query.trim().toLowerCase());
    return [
      ...(requested
        ? [
            {
              key: 'requested',
              content: <RepositoryRow name={REQUESTED} detail="in any repository" />,
              pick: () => choose('requested'),
            },
          ]
        : []),
      ...matchRepositories(repositories.data ?? [], query).map((repository) => ({
        key: repository.path,
        content: <RepositoryRow name={repository.name} detail={repository.slug} />,
        pick: () => choose(repository),
      })),
    ];
  };
  const pullRequestRows = ({ kind }: ReviewSource): Row[] => {
    const found = pullRequests.data?.pullRequests ?? [];
    return (kind === 'link' ? found : filterPullRequests(found, query)).map((pullRequest) => {
      const { slug, number, repoPath } = pullRequest;
      return {
        key: `${slug}#${number}`,
        content: <PullRequestRow pullRequest={pullRequest} showSlug={kind !== 'repository'} />,
        ...(repoPath !== null && { pick: () => begin(pullRequest, repoPath) }),
      };
    });
  };
  const rows = source ? pullRequestRows(source) : repositoryRows();
  const active = Math.max(
    rows.findIndex((row) => row.key === activeKey),
    0,
  );
  // A list that shows or scrolls under a pointer that rests sends mouse events too. They must not
  // move the mark, because Enter starts the marked review.
  const pointer = useRef<string | null>(null);
  const onMouseMove = (event: MouseEvent, key: string) => {
    const place = `${event.screenX},${event.screenY}`;
    if (pointer.current !== null && pointer.current !== place) setActiveKey(key);
    pointer.current = place;
  };
  const optionId = (position: number) => `${listId}-${position}`;

  const mark = (position: number) => {
    const next = Math.min(Math.max(position, 0), rows.length - 1);
    setActiveKey(rows[next]?.key ?? null);
    document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') mark(active + 1);
    else if (event.key === 'ArrowUp') mark(active - 1);
    else if (event.key === 'Enter') rows[active]?.pick?.();
    // A held Backspace empties the field and stays in the step.
    else if (event.key === 'Backspace' && query === '' && choice && !event.repeat) choose(null);
    else return;
    event.preventDefault();
  };

  return (
    <Dialog label="Start a review" onClose={onClose} busy={start.busy} top width={620}>
      <div className={styles.field}>
        <input
          ref={field}
          className={launcher.input}
          value={query}
          readOnly={start.busy}
          placeholder={
            choice
              ? 'Filter by title, number, author or branch'
              : 'Type a repo name, or paste a pull request link'
          }
          role="combobox"
          aria-label={choice ? 'Filter or pull request link' : 'Repo name or pull request link'}
          aria-expanded={rows.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={rows[active] ? optionId(active) : undefined}
          onChange={(event) => search(event.target.value)}
          onKeyDown={(event) => !start.busy && onKeyDown(event)}
        />
        {choice && (
          <button
            type="button"
            className={styles.choice}
            aria-label={`${nameOf(choice)}, back to the repositories`}
            title="Back to the repositories"
            disabled={start.busy}
            onClick={() => choose(null)}
          >
            {nameOf(choice)}
          </button>
        )}
      </div>
      <ul
        ref={list}
        id={listId}
        className={launcher.results}
        role="listbox"
        aria-label={source ? 'Pull requests' : 'Repositories'}
      >
        {rows.map((row, position) => (
          <li
            key={row.key}
            id={optionId(position)}
            role="option"
            aria-selected={position === active}
            aria-disabled={!row.pick}
            onMouseMove={(event) => onMouseMove(event, row.key)}
            // Keeps the focus in the field, which owns the keyboard of the list.
            onMouseDown={(event) => event.preventDefault()}
            onClick={row.pick}
          >
            {row.content}
          </li>
        ))}
      </ul>
      {(read.isPending || read.error || incomplete || startError || rows.length === 0) && (
        <div className={styles.message}>
          {read.isPending ? (
            <p role="status">
              {source?.kind === 'link'
                ? 'Looking for the pull request'
                : source
                  ? 'Loading the open pull requests'
                  : 'Loading the repositories'}
              <LoadingDots />
            </p>
          ) : (
            rows.length === 0 && !read.error && <p>{emptyText(source, choice, query)}</p>
          )}
          <ErrorText error={read.error?.message ?? null} />
          <ErrorText error={incomplete ? `Some pull requests are missing. ${incomplete}` : null} />
          <ErrorText error={startError} />
        </div>
      )}
      <footer className={launcher.footer}>
        {start.busy && starting ? (
          <span role="status">
            Starting the review of #{starting.number} in a worktree
            <LoadingDots />
          </span>
        ) : (
          <>
            {rows[active]?.pick && (
              <span>{source ? 'Enter starts the review' : 'Enter picks the repository'}</span>
            )}
            {choice ? (
              <span>Backspace goes back to the repositories</span>
            ) : (
              !source && <span>A pull request link skips this step</span>
            )}
            <span>Esc closes</span>
          </>
        )}
      </footer>
    </Dialog>
  );
}

function emptyText(source: ReviewSource | null, choice: Choice | null, query: string): string {
  if (!source) return 'No repository matches.';
  if (source.kind === 'link') return 'This pull request does not exist, or you cannot see it.';
  if (query.trim()) return 'No open pull request matches.';
  return source.kind === 'requested'
    ? 'No pull request asks for your review.'
    : `No open pull requests in ${choice && nameOf(choice)}.`;
}

function RepositoryRow({ name, detail }: { name: string; detail: string }) {
  return (
    <>
      <span className={launcher.name}>{name}</span>
      <span className={launcher.detail}>{detail}</span>
    </>
  );
}

const stateLabel = { open: null, draft: 'Draft', merged: 'Merged', closed: 'Closed' } as const;

function PullRequestRow({
  pullRequest,
  showSlug,
}: {
  pullRequest: ReviewCandidate;
  /** Whether the row names its repository, for a list of more than one repository. */
  showSlug: boolean;
}) {
  const { slug, number, title, author, headRefName, baseRefName, state } = pullRequest;
  return (
    <span className={styles.pullRequest}>
      <span className={styles.line}>
        <span className={styles.title}>
          #{number} {title}
        </span>
        {stateLabel[state] && <Badge>{stateLabel[state]}</Badge>}
        {pullRequest.reviewRequested && <Badge tone="attention">Asked of you</Badge>}
      </span>
      <span className={styles.meta}>
        {showSlug && `${slug} · `}
        {headRefName} → {baseRefName} · by {author}
      </span>
      {pullRequest.repoPath === null && (
        <span className={styles.hint}>Clone {slug} on this machine to review it</span>
      )}
    </span>
  );
}
