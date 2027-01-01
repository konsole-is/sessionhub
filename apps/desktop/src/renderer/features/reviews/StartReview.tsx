import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import type { ReviewCandidate, ReviewRepository } from '@sessionhub/protocol';
import {
  useConfig,
  useFeature,
  useReviewPullRequests,
  useReviewRepositories,
  type ReviewSource,
} from '../../api/queries.ts';
import type { StartRequest } from '../launcher/starts.ts';
import { Badge } from '../../components/Badge.tsx';
import { agentLabel } from '../../components/format.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { LoadingDots } from '../../components/LoadingDots.tsx';
import changes from '../changes/Changes.module.css';
import launcher from '../launcher/Launcher.module.css';
import { filterPullRequests, isLink, matchRepositories } from './pickerFilter.ts';
import { autoreviewHint } from './review.ts';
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
  isOwn?: boolean;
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
 * machine cannot start. The app closes the picker as soon as the owner picks a pull request.
 */
export function StartReview({
  onClose,
  onStart,
  modal = true,
}: {
  onClose: () => void;
  onStart: (start: StartRequest) => void;
  /** False when something outside the picker stays in use, as `Dialog` has it. */
  modal?: boolean;
}) {
  const listId = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const started = useRef(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [query, setQuery] = useState('');
  // The key and not the position, so that a list that loads again keeps the marked row.
  const [activeKey, setActiveKey] = useState<string | null>(null);

  // What the owner chose here, or null while the settings decide.
  const [approves, setApproves] = useState<boolean | null>(null);
  const [runs, setRuns] = useState<boolean | null>(null);

  const config = useConfig().data;
  const canApprove = useFeature('review-approval') ?? false;
  const approveWithoutReview =
    canApprove && (approves ?? config?.reviews.follow.approveWithoutReview ?? false);
  const canAutoreview = useFeature('autoreview') ?? false;
  const canOwnAutoreview = useFeature('autoreview-own') ?? false;
  const wantsAutoreview = runs ?? config?.reviews.follow.autoreview ?? false;
  const autoreview = canAutoreview && wantsAutoreview;
  const source = sourceOf(choice, query);
  const repositories = useReviewRepositories();
  const settled = useSettled(query, LINK_SETTLE_MS);
  const pullRequests = useReviewPullRequests(source, source?.kind !== 'link' || settled);
  const read = source ? pullRequests : repositories;
  const incomplete = source && pullRequests.data?.incomplete;

  const search = (text: string) => {
    setQuery(text);
    setActiveKey(null);
    // The mark is on the first row again, so that row must be in view.
    if (list.current) list.current.scrollTop = 0;
  };
  const choose = (next: Choice | null) => {
    setChoice(next);
    search('');
    field.current?.focus();
  };
  const begin = ({ slug, number, title, isOwn }: ReviewCandidate, cwd: string) => {
    if (started.current) return;
    started.current = true;
    const runsReview = (isOwn ? canOwnAutoreview : canAutoreview) && wantsAutoreview;
    const approvesReview = !isOwn && approveWithoutReview;
    onStart({
      cwd,
      name: `#${number} ${title}`,
      review: {
        slug,
        number,
        ...(runsReview
          ? { autoreview: true }
          : approvesReview
            ? { approveWithoutReview: true }
            : {}),
      },
    });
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
        ...(pullRequest.isOwn ? { isOwn: true } : {}),
        ...(repoPath !== null && { pick: () => begin(pullRequest, repoPath) }),
      };
    });
  };
  const rows = source ? pullRequestRows(source) : repositoryRows();
  const active = Math.max(
    rows.findIndex((row) => row.key === activeKey),
    0,
  );
  const activeIsOwn = Boolean(rows[active]?.isOwn);
  const showAutoreview = activeIsOwn ? canOwnAutoreview : canAutoreview;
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
    <Dialog
      label="Start a review"
      onClose={onClose}
      top
      width={620}
      modal={modal}
      data-tour="review-launcher"
    >
      <div className={styles.field}>
        <input
          ref={field}
          className={launcher.input}
          value={query}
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
          onKeyDown={onKeyDown}
        />
        {choice && (
          <button
            type="button"
            className={styles.choice}
            aria-label={`${nameOf(choice)}, back to the repositories`}
            title="Back to the repositories"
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
      {(read.isPending || read.error || incomplete || rows.length === 0) && (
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
        </div>
      )}
      {source && config && canApprove && !activeIsOwn && (
        // The field keeps the focus, so that Enter still starts the review.
        <label className={styles.approves} onMouseDown={(event) => event.preventDefault()}>
          <input
            type="checkbox"
            className={changes.checkbox}
            checked={approveWithoutReview || autoreview}
            disabled={autoreview}
            onChange={(event) => setApproves(event.target.checked)}
          />
          <span>
            Let {agentLabel(config.defaultAgent)} approve if it finds nothing
            <small>You get a notification with the reason.</small>
          </span>
        </label>
      )}
      {source && config && showAutoreview && (
        <label className={styles.approves} onMouseDown={(event) => event.preventDefault()}>
          <input
            type="checkbox"
            className={changes.checkbox}
            checked={wantsAutoreview}
            onChange={(event) => setRuns(event.target.checked)}
          />
          <span>
            Let {agentLabel(config.defaultAgent)} run the whole review
            <small>{autoreviewHint(agentLabel(config.defaultAgent), activeIsOwn)}</small>
          </span>
        </label>
      )}
      <footer className={launcher.footer}>
        {rows[active]?.pick && (
          <span>{source ? 'Enter starts the review' : 'Enter picks the repository'}</span>
        )}
        {choice ? (
          <span>Backspace goes back to the repositories</span>
        ) : (
          !source && <span>A pull request link skips this step</span>
        )}
        <span>Esc closes</span>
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
