import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import type { Change, ChangeFile, DiffFile, Thread, Workspace } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { Badge, type Tone } from '../../components/Badge.tsx';
import { Icon, type IconName } from '../../components/Icon.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Skeleton, SkeletonRows } from '../../components/Skeleton.tsx';
import { basename, plural } from '../../components/format.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import { useOwnMoves } from '../../keys/FocusZones.tsx';
import { NavigationVisible } from '../session/NavigationLayout.tsx';
import { ChangeTotals } from './ChangeTotals.tsx';
import { DiffStat } from './DiffStat.tsx';
import {
  hasHeadings,
  inReviewOrder,
  isFinished,
  underContainedHeading,
  underFinishedHeading,
} from './review-order.ts';
import { rangeLabel } from './ThreadBlock.tsx';
import { fileKey, waitingForSession } from './threads.ts';
import styles from './Changes.module.css';

const prStateLabel: Record<NonNullable<Workspace['pullRequest']>['state'], string> = {
  open: 'open',
  draft: 'draft',
  merged: 'merged',
  closed: 'closed',
};

export interface FileRef {
  root: string;
  path: string;
}

interface ThreadBadge {
  tone: Tone;
  title: (count: number) => string;
}

const openComments: ThreadBadge = {
  tone: 'attention',
  title: (count) => plural(count, 'open comment'),
};

interface FileNavProps {
  workspaces: Workspace[];
  threads: Thread[];
  selected: FileRef | null;
  onSelect: (file: FileRef) => void;
  onOpenThread?: (thread: Thread) => void;
  /** The color of the thread count of a file, and the text that its tooltip gives for a count. */
  threadBadge?: ThreadBadge;
  /** More marks on the row of a file, after its thread count. */
  fileBadge?: (file: FileRef) => ReactNode;
  /** Puts the groups under a heading for each pull request, once a folder has one. */
  byPullRequest?: boolean;
  /** Shows the lines that each folder adds and deletes above its groups. */
  totals?: boolean;
  /** A new number opens the groups that hold the selected file and scrolls to its row. */
  reveal?: number;
  /** Why the files of the folder at `root` did not load. */
  folderError?: ((root: string) => Error | null) | undefined;
  /** The root of the folder that the tab opens at. It shows open while it loads. */
  expected?: string | undefined;
  /** Called with the folders whose files the owner wants to see now, when they did not load yet. */
  onShow?: ((roots: string[]) => void) | undefined;
  /** Called when the owner picks a folder that still loads, to open its next file. */
  onOpenFolder?: (() => void) | undefined;
  /** Another file opens soon, so a folder that the owner picked before does not. */
  opensOther?: boolean | undefined;
}

const folded = (file: ChangeFile) => file.role === 'generated' || file.role === 'mechanical';

/** The first file of a group that is not reviewed, or its first file when all are. */
export function firstToReview(change: Change): ChangeFile | undefined {
  return change.files.find((file) => !file.reviewed) ?? change.files[0];
}

/**
 * The file to read next in a folder: its first file that is not reviewed, without the files that
 * the base branch already has. Its first file when nothing waits for a review.
 */
export function nextInFolder(workspace: Workspace): ChangeFile | undefined {
  return (
    workspace.changes
      .filter((change) => change.kind !== 'landed')
      .flatMap((change) => change.files)
      .find((file) => !file.reviewed) ?? workspace.changes[0]?.files[0]
  );
}

/** A merged folder whose files main has: nothing in it waits for a review. */
const isMergedOnMain = (workspace: Workspace) =>
  workspace.pullRequest?.state === 'merged' &&
  workspace.changes.length > 0 &&
  workspace.changes.every((change) => change.kind === 'landed');

const fileCount = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

/** The files of some folders, and how far their review is. */
function reviewProgress(workspaces: Workspace[]) {
  const changes = workspaces.flatMap((workspace) => workspace.changes);
  const files = changes.flatMap((change) => change.files);
  const toReview = changes
    .filter((change) => change.kind !== 'landed')
    .flatMap((change) => change.files);
  const reviewed = toReview.filter((file) => file.reviewed).length;
  const waits = toReview.length > 0;
  const done = waits && reviewed === toReview.length;
  const label = done ? 'reviewed' : `${reviewed} of ${toReview.length}`;
  return { files, waits, done, label: waits ? label : fileCount(files.length) };
}

function FileRow({
  fileKey: key,
  file,
  diff,
  open,
  threadBadge,
  selected,
  onSelect,
  test = false,
  hiddenTests = 0,
  badge,
  children,
}: {
  /** Names the row for the keyboard: the folder and the path of the file. */
  fileKey: string;
  file: ChangeFile;
  diff: DiffFile | undefined;
  /** How many unresolved threads the file has. */
  open: number;
  threadBadge: ThreadBadge;
  selected: boolean;
  onSelect: () => void;
  /** The row is a test under its code file. */
  test?: boolean;
  /** How many tests sit under the file while they are hidden. */
  hiddenTests?: number;
  badge?: ReactNode;
  children?: ReactNode;
}) {
  const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/') + 1) : '';
  return (
    <li>
      <button
        type="button"
        className={styles.navFile}
        data-file-key={key}
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
        title={file.path}
      >
        <span className={styles.navCheck}>{file.reviewed && <Icon name="check" size={12} />}</span>
        {test && (
          <span className={styles.navTestMark} aria-hidden="true">
            └
          </span>
        )}
        <span className={styles.navPath}>
          <span className={styles.navDir}>{dir}</span>
          {basename(file.path)}
        </span>
        {hiddenTests > 0 && (
          <span className={styles.navTestCount}>
            {hiddenTests} {hiddenTests === 1 ? 'test' : 'tests'}
          </span>
        )}
        {open > 0 && (
          <Badge tone={threadBadge.tone} label={threadBadge.title(open)}>
            <Icon name="comment" size={12} />
            {open}
          </Badge>
        )}
        {badge}
        {diff && <DiffStat additions={diff.additions} deletions={diff.deletions} />}
      </button>
      {children}
    </li>
  );
}

function PullRequestLink({ pr }: { pr: NonNullable<Workspace['pullRequest']> }) {
  return (
    <a
      href={pr.url}
      onClick={(event) => {
        event.preventDefault();
        void bridge().openUrl(pr.url);
      }}
    >
      #{pr.number}
    </a>
  );
}

/**
 * The small line under a group name: the folder when the view has several, its branch, and
 * its pull request or the branch that it is compared against.
 */
function BranchLine({
  workspace,
  showName,
  onOpen,
}: {
  workspace: Workspace;
  showName: boolean;
  /** Makes the line a button. `enter` is true for the keyboard. */
  onOpen?: (enter: boolean) => void;
}) {
  const pr = workspace.pullRequest;
  const parts: ReactNode[] = [];
  if (showName) parts.push(workspace.name);
  if (workspace.branch) parts.push(workspace.branch);
  if (pr)
    parts.push(
      <>
        <PullRequestLink pr={pr} /> {prStateLabel[pr.state]}
      </>,
    );
  else if (workspace.baseRef)
    parts.push(
      <span title={workspace.base ?? undefined}>
        against {workspace.baseRef.replace(/^origin\//, '')}
      </span>,
    );
  if (parts.length === 0) return null;
  const text = parts.map((part, index) => (
    <span key={index}>
      {index > 0 && ' · '}
      {part}
    </span>
  ));
  return (
    <p className={styles.navBranch} data-pr-state={pr?.state}>
      <Icon name="pullRequest" size={12} />
      {onOpen ? (
        <button
          type="button"
          className={styles.navBranchOpen}
          data-group-title
          onClick={() => onOpen(false)}
          onKeyDown={(event) => {
            if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
            if (!['Enter', 'ArrowRight', ' '].includes(event.key)) return;
            onOpen(true);
            event.preventDefault();
          }}
        >
          {text}
        </button>
      ) : (
        <span className={styles.navBranchText}>{text}</span>
      )}
    </p>
  );
}

/**
 * Whether a group is open. A group starts open unless it waits for nothing: the files that
 * main already has, or a group whose files are all reviewed. It folds when its last file is
 * marked reviewed, and opens when the selection moves to another file in it. `held` is the
 * path of the file on screen when the group holds it. Each new number in `reveal` opens the
 * group again if it holds that file, and so does a mount with a number above 0. The files that
 * arrive after `pending` count as a mount, but a group that the owner opened stays open.
 */
function useGroupOpen(
  startsOpen: boolean,
  done: boolean,
  held: string | null,
  reveal: number,
  pending = false,
) {
  const [open, setOpen] = useState<boolean | null>(reveal > 0 && held !== null ? true : null);
  const [seen, setSeen] = useState({ done, held, reveal, pending });
  if (
    seen.done !== done ||
    seen.held !== held ||
    seen.reveal !== reveal ||
    seen.pending !== pending
  ) {
    setSeen({ done, held, reveal, pending });
    if (seen.pending) {
      if (reveal > 0 && held !== null) setOpen(true);
    } else if (held !== null && reveal !== seen.reveal) setOpen(true);
    else if (done && !seen.done) setOpen(null);
    else if (held !== null && held !== seen.held) setOpen(true);
  }
  return [open ?? (startsOpen && !done), setOpen] as const;
}

function GroupHead({
  title,
  open,
  current,
  onToggle,
  onTitle,
  onEnter,
  icon,
  badge,
  count,
  children,
}: {
  title: string;
  open: boolean;
  /** The group holds the file on screen. */
  current: boolean;
  onToggle: () => void;
  onTitle: () => void;
  /** Opens the group at the file to read next, and moves the focus there. */
  onEnter: () => void;
  /** Stands before the name. */
  icon?: ReactNode;
  badge?: ReactNode;
  count: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={styles.navGroupHead} data-group-head data-current={current ? '' : undefined}>
      <button
        type="button"
        className={styles.navFold}
        aria-expanded={open}
        aria-label={`${open ? 'Fold' : 'Unfold'} ${title}`}
        onClick={onToggle}
      >
        <Icon name="chevron" size={12} />
      </button>
      {icon}
      <div className={styles.navGroupText}>
        <button
          type="button"
          className={styles.navChangeTitle}
          data-group-title
          // While the file on screen is folded away, its group stands in for it.
          aria-current={current && !open ? 'true' : undefined}
          onClick={onTitle}
          onKeyDown={(event) => {
            if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
            if (event.key === 'Enter' || event.key === 'ArrowRight') onEnter();
            else if (event.key === ' ') onToggle();
            else return;
            event.preventDefault();
          }}
        >
          {title}
        </button>
        {badge}
        {children}
      </div>
      <span className={styles.navCount}>{count}</span>
    </div>
  );
}

interface GroupProps {
  workspace: Workspace;
  /** The groups sit under a heading that names the branch and the pull request. */
  underHeading?: boolean;
  showName: boolean;
  diffs: Map<string, DiffFile>;
  openThreads: Map<string, number>;
  threadBadge: ThreadBadge;
  selected: FileRef | null;
  onSelect: (file: FileRef) => void;
  /** Opens a file and moves the focus to its row. */
  onEnter: (file: FileRef) => void;
  fileBadge?: (file: FileRef) => ReactNode;
  totals: boolean;
  /** The branch of the folder that has every commit of this one. */
  container: string | undefined;
  /** The section shows nothing, and remembers whether it is open. */
  hidden: boolean;
  /** A new number asks the groups to show the file on screen. */
  reveal: number;
  /** Why the files of the folder did not load. */
  error: Error | null;
  /** The tab opens at this folder. */
  expected: boolean;
  /** Loads the files of the folder before the others, now and after each change. */
  onShow: () => void;
  /** Opens the file to read next once the folder loads. With `enter`, the focus moves to its row. */
  onOpenWhenLoaded: (enter: boolean) => void;
}

/**
 * The changed tests of a group that sit under a code file of the same group, by the path of
 * that code file. A test linked to several code files sits under the first one.
 */
function testsUnder(files: ChangeFile[]): Map<string, ChangeFile[]> {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const under = new Map<string, ChangeFile[]>();
  const placed = new Set<string>();
  for (const file of files) {
    if (placed.has(file.path)) continue;
    for (const link of file.tests) {
      const test = byPath.get(link.testPath);
      if (!test || test === file || placed.has(test.path) || under.has(test.path)) continue;
      placed.add(test.path);
      under.set(file.path, [...(under.get(file.path) ?? []), test]);
    }
  }
  return under;
}

/**
 * Rows for the files of a group. Each code file carries its changed tests, shown under it while
 * the code file or one of those tests is open.
 */
function rowsOf(
  { workspace, diffs, openThreads, threadBadge, selected, onSelect, fileBadge }: GroupProps,
  files: ChangeFile[],
) {
  const under = testsUnder(files);
  const nested = new Set([...under.values()].flat().map((test) => test.path));
  const isSelected = (file: ChangeFile) =>
    selected?.root === workspace.root && selected.path === file.path;
  const row = (file: ChangeFile, test: boolean, tests: ChangeFile[] = []) => {
    const showTests = isSelected(file) || tests.some(isSelected);
    return (
      <FileRow
        key={file.path}
        fileKey={fileKey(workspace.root, file.path)}
        file={file}
        diff={diffs.get(file.path)}
        open={openThreads.get(fileKey(workspace.root, file.path)) ?? 0}
        threadBadge={threadBadge}
        selected={isSelected(file)}
        onSelect={() => onSelect({ root: workspace.root, path: file.path })}
        test={test}
        hiddenTests={showTests ? 0 : tests.length}
        badge={fileBadge?.({ root: workspace.root, path: file.path })}
      >
        {showTests && tests.length > 0 && <ul>{tests.map((child) => row(child, true))}</ul>}
      </FileRow>
    );
  };
  return files
    .filter((file) => !nested.has(file.path))
    .map((file) => row(file, false, under.get(file.path)));
}

/** The path of the file on screen when it is one of these files of the folder, or null. */
function heldPath(selected: FileRef | null, workspace: Workspace, files: ChangeFile[]) {
  if (selected?.root !== workspace.root) return null;
  return files.some((file) => file.path === selected.path) ? selected.path : null;
}

function ChangeGroup(props: GroupProps & { change: Change }) {
  const { workspace, change, showName, selected, onSelect } = props;
  const landed = change.kind === 'landed';
  const reviewedCount = change.files.filter((file) => file.reviewed).length;
  const done = !landed && reviewedCount === change.files.length;
  const held = heldPath(selected, workspace, change.files);
  const [open, setGroupOpen] = useGroupOpen(!landed, done, held, props.reveal);
  const setOpen = (next: boolean) => {
    if (next) props.onShow();
    setGroupOpen(next);
  };
  const main = change.files.filter((file) => !folded(file));
  const rest = change.files.filter(folded);
  const heldInRest = heldPath(selected, workspace, rest);
  const foldedSelection = heldInRest !== null;
  const [showFolded, setShowFolded] = useGroupOpen(
    foldedSelection,
    false,
    heldInRest,
    props.reveal,
  );
  // A click on the name of a folded group opens it at the file to read next.
  const onTitle = () => {
    if (open) return setOpen(false);
    setOpen(true);
    const next = firstToReview(change);
    if (next) onSelect({ root: workspace.root, path: next.path });
  };
  const onEnter = () => {
    setOpen(true);
    const next = firstToReview(change);
    if (next) props.onEnter({ root: workspace.root, path: next.path });
  };
  return (
    <li className={styles.navChange} data-kind={change.kind} data-group>
      <GroupHead
        title={change.title}
        open={open}
        current={held !== null}
        onToggle={() => setOpen(!open)}
        onTitle={onTitle}
        onEnter={onEnter}
        badge={change.tooBig && <Badge tone="attention">too big to review well</Badge>}
        count={
          landed
            ? fileCount(change.files.length)
            : done
              ? 'reviewed'
              : `${reviewedCount} of ${change.files.length}`
        }
      >
        {landed ? (
          <p className={styles.navNote}>{change.summary}</p>
        ) : (
          !props.underHeading && <BranchLine workspace={workspace} showName={showName} />
        )}
      </GroupHead>
      {open && <ul>{rowsOf(props, main)}</ul>}
      {open && rest.length > 0 && (
        <>
          <button
            type="button"
            className={styles.navFolded}
            onClick={() => setShowFolded(!showFolded)}
            aria-expanded={showFolded}
            aria-current={!showFolded && foldedSelection ? 'true' : undefined}
          >
            {rest.length} generated or mechanical {rest.length === 1 ? 'file' : 'files'}
          </button>
          {showFolded && <ul>{rowsOf(props, rest)}</ul>}
        </>
      )}
    </li>
  );
}

/** A merged folder whose files main already has, as one folded group. */
function MergedGroup(props: GroupProps) {
  const { workspace, showName, selected, onSelect } = props;
  const files = workspace.changes.flatMap((change) => change.files);
  const held = heldPath(selected, workspace, files);
  const [open, setGroupOpen] = useGroupOpen(false, false, held, props.reveal);
  const setOpen = (next: boolean) => {
    if (next) props.onShow();
    setGroupOpen(next);
  };
  const onTitle = () => {
    if (open) return setOpen(false);
    setOpen(true);
    if (files[0]) onSelect({ root: workspace.root, path: files[0].path });
  };
  const onEnter = () => {
    setOpen(true);
    if (files[0]) props.onEnter({ root: workspace.root, path: files[0].path });
  };
  return (
    <li className={styles.navChange} data-kind="landed" data-group>
      <GroupHead
        title="Merged, nothing to review"
        open={open}
        current={held !== null}
        onToggle={() => setOpen(!open)}
        onTitle={onTitle}
        onEnter={onEnter}
        count={fileCount(files.length)}
      >
        <BranchLine workspace={workspace} showName={showName} />
      </GroupHead>
      {open && <ul>{rowsOf(props, files)}</ul>}
    </li>
  );
}

const FILE_ROWS = ['78%', '64%', '86%'];

/** The place of the files of a folder that did not load yet, or could not load. */
const PendingFiles = ({ error }: { error: Error | null }) =>
  error ? (
    <ErrorText error={error.message} />
  ) : (
    <SkeletonRows label="Loading the files" widths={FILE_ROWS} />
  );

/**
 * One folder under a heading that stays in view: its pull request, or its branch without one. Only
 * the folder that holds the file on screen starts open.
 */
function PullRequestSection(props: GroupProps) {
  const { workspace, showName, selected, onSelect } = props;
  const pr = workspace.pullRequest;
  const { files, waits, done, label } = reviewProgress([workspace]);
  const held = heldPath(selected, workspace, files);
  const pending = !!workspace.filesPending;
  // Kept, so that the section stays open when its files land on the base branch.
  const [startsOpen, setStartsOpen] = useState(held !== null && waits);
  const [open, setOpen] = useGroupOpen(
    pending ? props.expected : startsOpen,
    done,
    held,
    props.reveal,
    pending,
  );
  const [reveal, setReveal] = useState(open && !pending ? 0 : 1);
  const [wasPending, setWasPending] = useState(pending);
  if (wasPending && !pending) {
    setWasPending(false);
    setStartsOpen(held !== null && waits);
    if (held !== null && waits) setReveal(0);
  }
  if ((!open || props.hidden) && reveal === 0) setReveal(1);
  if (props.hidden) return null;
  const next = nextInFolder(workspace);
  const onToggle = () => {
    if (!open) props.onShow();
    setOpen(!open);
  };
  const onTitle = () => {
    if (open) return setOpen(false);
    setOpen(true);
    props.onShow();
    if (pending) props.onOpenWhenLoaded(false);
    if (next) onSelect({ root: workspace.root, path: next.path });
  };
  const onEnter = () => {
    setOpen(true);
    setReveal((count) => count + 1);
    props.onShow();
    if (pending) props.onOpenWhenLoaded(true);
    if (next) props.onEnter({ root: workspace.root, path: next.path });
  };
  const base = workspace.baseRef?.replace(/^origin\//, '');
  const { branch } = workspace;
  const against = base && (branch ? `${branch} → ${base}` : `against ${base}`);
  const branches = branch === base ? branch : (against ?? branch);
  const name = workspace.isGit ? 'No pull request yet' : workspace.name;
  const line = [
    pr && prStateLabel[pr.state],
    // Several folders can be without a pull request, so their headings need the name.
    !pr && showName && workspace.isGit && workspace.name,
    props.container && `in ${props.container}`,
    branches,
  ].filter(Boolean);
  let content: ReactNode;
  if (pending) content = <PendingFiles error={props.error} />;
  else if (files.length === 0)
    content = (
      <p className={styles.muted}>
        {workspace.isGit ? 'No changes against the base branch.' : 'Not a git repository.'}
      </p>
    );
  else if (isMergedOnMain(workspace)) content = <ul>{rowsOf(props, files)}</ul>;
  else
    content = (
      <ul>
        {workspace.changes.map((change) => (
          <ChangeGroup
            key={change.id}
            change={change}
            {...props}
            underHeading
            reveal={props.reveal + reveal}
          />
        ))}
      </ul>
    );
  let count: ReactNode = label;
  if (pending) count = props.error ? 'not loaded' : <Skeleton width="4ch" />;
  else if (files.length === 0) count = workspace.isGit ? 'no changes' : 'no git';
  return (
    <section className={styles.navSection} data-group data-pr-state={pr?.state}>
      <GroupHead
        title={pr ? (pr.title ?? 'Pull request') : name}
        open={open}
        current={held !== null}
        onToggle={onToggle}
        onTitle={onTitle}
        onEnter={onEnter}
        icon={
          <span className={styles.navSectionIcon}>
            <Icon name={pr ? 'pullRequest' : 'branch'} size={14} />
          </span>
        }
        badge={pr && <PullRequestLink pr={pr} />}
        count={count}
      >
        {line.length > 0 && (
          <p className={styles.navSectionLine} title={workspace.root}>
            {line.join(' · ')}
          </p>
        )}
      </GroupHead>
      {open && (
        <div className={styles.navSectionBody}>
          {props.totals && <ChangeTotals workspace={workspace} place="list" onOpen={onEnter} />}
          {/* An older list of files stays when a new read fails. */}
          {!pending && props.error && <ErrorText error={props.error.message} />}
          {content}
        </div>
      )}
    </section>
  );
}

/** Such as "2 merged, 1 closed". */
function finishedTitle(workspaces: Workspace[]): string {
  const merged = workspaces.filter(({ pullRequest }) => pullRequest?.state === 'merged').length;
  const closed = workspaces.length - merged;
  return [merged > 0 && `${merged} merged`, closed > 0 && `${closed} closed`]
    .filter(Boolean)
    .join(', ');
}

interface Shared {
  workspaces: Workspace[];
  /** One of the folders holds the file on screen. */
  current: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
}

/** The state of a heading that several folders share. It asks for their files when it opens. */
function useSharedHeading(
  workspaces: Workspace[],
  selected: FileRef | null,
  reveal: number,
  onShow: (roots: string[]) => void,
): Shared {
  const holder = workspaces.find((workspace) => workspace.root === selected?.root);
  const held =
    holder && selected && heldPath(selected, holder, reviewProgress([holder]).files) !== null
      ? fileKey(selected.root, selected.path)
      : null;
  const [startsOpen] = useState(held !== null);
  const [open, setOpen] = useGroupOpen(startsOpen, false, held, reveal);
  useEffect(() => {
    if (!open) return;
    const pending = workspaces.filter(({ filesPending }) => filesPending);
    if (pending.length > 0) onShow(pending.map(({ root }) => root));
  });
  return { workspaces, current: held !== null, open, setOpen };
}

/** A heading that several folders share. Their sections follow it. */
function SharedHeading({
  title,
  icon,
  shared: { workspaces, open, current, setOpen },
}: {
  title: string;
  icon: IconName;
  shared: Shared;
}) {
  const section = useRef<HTMLElement>(null);
  const onEnter = () => {
    flushSync(() => setOpen(true));
    section.current?.nextElementSibling?.querySelector<HTMLElement>('[data-group-title]')?.focus();
  };
  return (
    <section ref={section} className={styles.navFinished} data-group>
      <GroupHead
        title={title}
        open={open}
        current={current}
        onToggle={() => setOpen(!open)}
        onTitle={() => setOpen(!open)}
        onEnter={onEnter}
        icon={
          <span className={styles.navSectionIcon}>
            <Icon name={icon} size={14} />
          </span>
        }
        // The files of these folders load only when the owner opens the heading.
        count={
          workspaces.some(({ filesPending }) => filesPending)
            ? null
            : reviewProgress(workspaces).label
        }
      />
    </section>
  );
}

/** One folder without a heading: its groups, or a line that says why it has none. */
function FolderSection(props: GroupProps) {
  const { workspace, showName, totals } = props;
  const [reveal, setReveal] = useState(0);
  const group = { ...props, reveal: props.reveal + reveal };
  const onOpen = () => {
    const next = nextInFolder(workspace);
    if (!next) return;
    setReveal((count) => count + 1);
    props.onEnter({ root: workspace.root, path: next.path });
  };
  if (workspace.filesPending)
    return (
      <section data-group>
        <BranchLine
          workspace={workspace}
          showName={showName}
          {...(props.error ? {} : { onOpen: props.onOpenWhenLoaded })}
        />
        <PendingFiles error={props.error} />
      </section>
    );
  if (workspace.changes.length === 0)
    return (
      <section>
        <BranchLine workspace={workspace} showName={showName} />
        {props.error && <ErrorText error={props.error.message} />}
        <p className={styles.muted}>
          {workspace.isGit ? 'No changes against the base branch.' : 'Not a git repository.'}
        </p>
      </section>
    );
  return (
    <section>
      {props.error && <ErrorText error={props.error.message} />}
      {totals && <ChangeTotals workspace={workspace} place="list" onOpen={onOpen} />}
      <ul>
        {isMergedOnMain(workspace) ? (
          <MergedGroup {...group} />
        ) : (
          workspace.changes.map((change) => (
            <ChangeGroup key={change.id} change={change} {...group} />
          ))
        )}
      </ul>
    </section>
  );
}

function OpenComments({
  threads,
  showRoot,
  onOpen,
}: {
  threads: Thread[];
  showRoot: boolean;
  onOpen: (thread: Thread) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useArrowList(list, { items: 'button' });
  return (
    <div className={styles.openComments}>
      <button
        type="button"
        className={styles.navFile}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Icon name="comment" size={14} />
        {plural(threads.length, 'open comment')}
        <Icon name={expanded ? 'up' : 'down'} size={12} />
      </button>
      {expanded && (
        <ul ref={list}>
          {threads.map((thread) => {
            const path = showRoot ? `${basename(thread.root)}/${thread.path}` : thread.path;
            const latest = thread.messages.at(-1);
            return (
              <li key={thread.id}>
                <button
                  type="button"
                  className={styles.commentLink}
                  data-comment-link={thread.id}
                  title={path}
                  onClick={() => onOpen(thread)}
                >
                  <span className={styles.navPath}>{path}</span>
                  <span className={styles.navCount}>{rangeLabel(thread)}</span>
                  {latest && (
                    <span className={styles.commentPreview}>
                      {waitingForSession(thread) && <span>Waiting for session · </span>}
                      {latest.body}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The changes of each folder of the session, each a group with its files. */
export function FileNav({
  workspaces,
  threads,
  selected,
  onSelect: openFile,
  onOpenThread,
  threadBadge = openComments,
  fileBadge,
  byPullRequest = false,
  totals = false,
  reveal = 0,
  folderError = () => null,
  expected,
  onShow = () => {},
  onOpenFolder = () => {},
  opensOther = false,
}: FileNavProps) {
  const open = useMemo(() => {
    const ready: Thread[] = [];
    const waiting: Thread[] = [];
    for (const thread of threads) {
      if (thread.resolved) continue;
      if (waitingForSession(thread)) waiting.push(thread);
      else ready.push(thread);
    }
    return [...ready, ...waiting];
  }, [threads]);
  const openThreads = useMemo(() => {
    const counts = new Map<string, number>();
    for (const thread of open) {
      const key = fileKey(thread.root, thread.path);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [open]);
  const diffsByRoot = useMemo(
    () =>
      new Map(
        workspaces.map((workspace) => [
          workspace.root,
          new Map(workspace.diff.map((diff) => [diff.path, diff])),
        ]),
      ),
    [workspaces],
  );
  const showName = workspaces.length > 1;
  const headings = byPullRequest && hasHeadings(workspaces);
  const nav = useRef<HTMLElement>(null);
  // The row to focus once it renders, after the keyboard opened a group at it.
  const focusRow = useRef<string | null>(null);
  useEffect(() => {
    if (focusRow.current === null) return;
    const rows = nav.current?.querySelectorAll<HTMLElement>('[data-file-key]') ?? [];
    const row = [...rows].find((candidate) => candidate.dataset.fileKey === focusRow.current);
    if (!row) return;
    row.focus();
    focusRow.current = null;
  });
  const visible = useContext(NavigationVisible);
  const revealed = useRef<number | null>(null);
  useEffect(() => {
    if (!visible || revealed.current === reveal) return;
    const first = revealed.current === null;
    revealed.current = reveal;
    if (!reveal) return;
    const list = nav.current?.querySelector<HTMLElement>('[data-list-scroller]');
    if (!list || (first && list.scrollHeight <= list.clientHeight)) return;
    list
      .querySelector('[data-file-key][aria-current="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [reveal, visible]);
  // The folder whose next file opens when its files arrive, unless the owner goes elsewhere first.
  const openNext = useRef<{
    root: string;
    enter: boolean;
    /** The file on screen, or null until the tab opens at one. */
    from: string | null;
    reveal: number;
  } | null>(null);
  const onSelect = (file: FileRef) => {
    openNext.current = null;
    openFile(file);
  };
  const onEnter = (file: FileRef) => {
    focusRow.current = fileKey(file.root, file.path);
    onSelect(file);
  };
  const selectedKey = selected && fileKey(selected.root, selected.path);
  useEffect(() => {
    const waits = openNext.current;
    if (!waits) return;
    waits.from ??= selectedKey;
    const { root, enter } = waits;
    const workspace = workspaces.find((candidate) => candidate.root === root);
    const stays = !opensOther && waits.from === selectedKey && waits.reveal === reveal;
    if (stays && workspace?.filesPending) return;
    openNext.current = null;
    const next = workspace && nextInFolder(workspace);
    if (!next || !stays) return;
    if (enter) onEnter({ root, path: next.path });
    else onSelect({ root, path: next.path });
  });
  // Shift and an arrow move to the nearest group name above or below; past the first or the
  // last group, the move goes on to the next part of the window.
  useOwnMoves(nav, (move, target) => {
    if ((move !== 'up' && move !== 'down') || !nav.current) return false;
    const titles = [...nav.current.querySelectorAll<HTMLElement>('[data-group-title]')];
    const own = target.closest('[data-group]')?.querySelector<HTMLElement>('[data-group-title]');
    // The totals of a folder without a heading stand above its groups, in none of them.
    const totals = own ? null : target.closest('[data-place="list"]');
    if (!own && !totals) return false;
    const index = own
      ? titles.indexOf(own)
      : titles.findIndex(
          (title) => totals!.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING,
        );
    const below = own ? index + 1 : index;
    const above = own && target !== own ? index : index - 1;
    const next = titles[move === 'down' ? below : above];
    next?.focus();
    return !!next;
  });
  // In a group, the arrows open the next or the previous file, and Escape or the left arrow
  // goes back to the group name.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (!target.matches('[data-file-key]')) return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const group = target.closest('[data-group]');
    if (!group) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const rows = [...group.querySelectorAll<HTMLElement>('[data-file-key]')];
      const next = rows[rows.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        next.focus();
        next.click();
      }
    } else if (event.key === 'Escape' || event.key === 'ArrowLeft') {
      group.querySelector<HTMLElement>('[data-group-title]')?.focus();
    } else return;
    event.preventDefault();
  };
  const ordered = byPullRequest ? inReviewOrder(workspaces) : workspaces;
  const contained = useSharedHeading(
    headings ? underContainedHeading(ordered) : [],
    selected,
    reveal,
    onShow,
  );
  const finished = useSharedHeading(
    headings ? underFinishedHeading(ordered) : [],
    selected,
    reveal,
    onShow,
  );
  const grouped = [...contained.workspaces, ...finished.workspaces];
  const closed = [contained, finished].flatMap(({ open, workspaces }) => (open ? [] : workspaces));
  const single = ordered.filter((workspace) => !grouped.includes(workspace));
  // A merged or closed pull request without a shared heading still comes after the other one.
  const last = contained.workspaces.length > 0 ? single.filter(isFinished) : [];
  const nameOf = (root: string | undefined) => {
    const folder = workspaces.find((workspace) => workspace.root === root);
    return folder && (folder.branch ?? folder.name);
  };
  const section = (workspace: Workspace) => {
    const props: GroupProps = {
      workspace,
      showName,
      diffs: diffsByRoot.get(workspace.root)!,
      openThreads,
      threadBadge,
      selected,
      onSelect,
      onEnter,
      totals,
      container: nameOf(workspace.containedIn),
      hidden: closed.includes(workspace),
      reveal,
      error: folderError(workspace.root),
      expected: expected === workspace.root,
      onShow: () => onShow([workspace.root]),
      onOpenWhenLoaded: (enter) => {
        openNext.current = { root: workspace.root, enter, from: selectedKey, reveal };
        onShow([workspace.root]);
        onOpenFolder();
      },
      ...(fileBadge ? { fileBadge } : {}),
    };
    return headings ? (
      <PullRequestSection key={workspace.root} {...props} />
    ) : (
      <FolderSection key={workspace.root} {...props} />
    );
  };
  return (
    <nav
      ref={nav}
      className={styles.nav}
      aria-label="Changed files"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      data-part
      data-part-start
    >
      {onOpenThread && open.length > 0 && (
        <OpenComments threads={open} showRoot={showName} onOpen={onOpenThread} />
      )}
      <div className={styles.navFiles} data-headings={headings || undefined} data-list-scroller>
        {/* One array, so that a section keeps its state when the shared heading comes or goes. */}
        {[
          ...single.filter((workspace) => !last.includes(workspace)).map(section),
          contained.workspaces.length > 0 && (
            <SharedHeading
              key="contained"
              title={`${contained.workspaces.length} already in another branch`}
              icon="branch"
              shared={contained}
            />
          ),
          ...contained.workspaces.map(section),
          finished.workspaces.length > 0 && (
            <SharedHeading
              key="finished"
              title={finishedTitle(finished.workspaces)}
              icon="pullRequest"
              shared={finished}
            />
          ),
          ...finished.workspaces.map(section),
          ...last.map(section),
        ]}
      </div>
    </nav>
  );
}
