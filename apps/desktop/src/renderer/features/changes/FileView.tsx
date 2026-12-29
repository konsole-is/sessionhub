import { Fragment, use, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Change, ChangeFile, LineNote, Thread, Workspace } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import {
  FileSourceContext,
  filesSource,
  isFileTooLarge,
  keys,
  useChangePatch,
  useFile,
} from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { basename, plural } from '../../components/format.ts';
import { isMarkdownFile } from '../files/linked-file.ts';
import { SharedFileContext } from '../overview/FilePage.tsx';
import { CodeView, type LineRange } from './CodeView.tsx';
import { DiffStat } from './DiffStat.tsx';
import { deletedFileRows, diffRows, fileRows, gapKey, splitLines, type Row } from './rows.ts';
import { TestsDrawer, uncoveredLineCount } from './TestsDrawer.tsx';
import { rangeLabel, ThreadBlock } from './ThreadBlock.tsx';
import {
  CreateThreadContext,
  SetReviewedContext,
  ViewerContext,
  type CommentKind,
} from './threads.ts';
import styles from './Changes.module.css';

export type ViewMode = 'diff' | 'file';

function firstLine(rows: Row[]): number {
  for (const row of rows) if (row.kind === 'line' && row.newNo !== null) return row.newNo;
  return 1;
}

function hiddenThreads(rows: Row[], threads: Thread[]) {
  const hidden = new Set(
    threads.flatMap((thread) => (thread.toLine === null ? [] : [thread.toLine])),
  );
  for (const row of rows) {
    if (!hidden.size) return [];
    if (row.kind === 'line' && row.newNo !== null && row.type !== 'del') hidden.delete(row.newNo);
  }
  return threads.filter((thread) => thread.toLine !== null && hidden.has(thread.toLine));
}

interface CommentableCodeProps {
  sessionId: string;
  root: string;
  path: string;
  rows: Row[];
  visible: boolean;
  targetLine?: number;
  content: string | null;
  threads: Thread[];
  focusedThread: number | null;
  notes?: LineNote[];
  uncovered?: Array<[number, number]> | null;
  onExpandGap?: (from: number, to: number) => void;
  /** Switches to the whole file, for comments on lines that the diff hides. */
  onShowWholeFile?: () => void;
  /** Reads the file as a rendered document. */
  onRead?: (() => void) | undefined;
  selection: LineRange | null;
  onSelectionChange: (range: LineRange | null) => void;
  renderLineExtras?: FileViewProps['renderLineExtras'];
  lineMarks?: FileViewProps['lineMarks'];
  renderLineForm?: FileViewProps['renderLineForm'];
}

/** Code that the owner can comment on: whole-file comments on top, line comments under their lines. */
function CommentableCode({
  sessionId,
  root,
  path,
  rows,
  visible,
  targetLine,
  content,
  threads,
  focusedThread,
  notes,
  uncovered,
  onExpandGap,
  onShowWholeFile,
  onRead,
  selection,
  onSelectionChange: setSelection,
  renderLineExtras,
  lineMarks,
  renderLineForm,
}: CommentableCodeProps) {
  const [commentOnFile, setCommentOnFile] = useState(false);
  const openInEditor = useAction();
  const fileThreads = threads.filter((thread) => thread.toLine === null);
  const hidden = useMemo(() => hiddenThreads(rows, threads), [rows, threads]);

  const createThread = use(CreateThreadContext);
  const create = (fromLine: number | null, toLine: number | null, body: string) =>
    createThread({ sessionId, root, path, fromLine, toLine, body });

  return (
    <>
      <div className={styles.fileActions} data-part>
        <Button size="sm" onClick={() => setCommentOnFile(true)}>
          <Icon name="comment" size={13} /> Comment on file
        </Button>
        {onRead && (
          <Button size="sm" variant="ghost" onClick={onRead}>
            <Icon name="document" size={13} /> Read rendered
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-disabled={openInEditor.busy}
          onClick={() =>
            void openInEditor.run(() =>
              request('files.openInEditor', {
                sessionId,
                root,
                path,
                line: selection?.from ?? firstLine(rows),
              }),
            )
          }
        >
          <Icon name="external" size={13} /> Open in editor
        </Button>
        <ErrorText error={openInEditor.error} />
      </div>
      {(fileThreads.length > 0 || commentOnFile) && (
        <div className={styles.fileThreads} data-part>
          {fileThreads.map((thread) => (
            <ThreadBlock key={thread.id} thread={thread} focused={thread.id === focusedThread} />
          ))}
          {commentOnFile && (
            // A part of its own, so Shift and an arrow pass it without entering its text box.
            <div
              data-part
              data-part-self
              tabIndex={-1}
              role="group"
              aria-label="Comment on the whole file"
            >
              <Composer
                autoFocus
                placeholder="Comment to the session on the whole file"
                onCancel={() => setCommentOnFile(false)}
                onSend={async (body) => {
                  await create(null, null, body);
                  setCommentOnFile(false);
                }}
              />
            </div>
          )}
        </div>
      )}
      {hidden.length > 0 && (
        <div className={styles.fileThreads} data-part>
          <div className={styles.muted}>
            Comments on lines that the diff does not show.{' '}
            {onShowWholeFile && (
              <button type="button" className={styles.link} onClick={onShowWholeFile}>
                Show the whole file
              </button>
            )}
          </div>
          {hidden.map((thread) => (
            <ThreadBlock key={thread.id} thread={thread} focused={thread.id === focusedThread} />
          ))}
        </div>
      )}
      <CodeView
        rows={rows}
        visible={visible}
        targetLine={targetLine}
        source={{ content, path }}
        threads={threads}
        selection={selection}
        onSelect={setSelection}
        focusedThread={focusedThread}
        {...(notes ? { notes } : {})}
        {...(uncovered !== undefined ? { uncovered } : {})}
        {...(onExpandGap ? { onExpandGap } : {})}
        {...(renderLineExtras
          ? { lineExtras: (line: number) => renderLineExtras(path, line) }
          : {})}
        {...(lineMarks ? { marks: lineMarks } : {})}
        composer={
          selection &&
          (renderLineForm ? (
            <Fragment key={`${selection.from}-${selection.to}`}>
              {renderLineForm(path, selection, () => setSelection(null))}
            </Fragment>
          ) : (
            <Composer
              key={`${selection.from}-${selection.to}`}
              autoFocus
              placeholder={`Comment to the session on ${rangeLabel({ fromLine: selection.from, toLine: selection.to }).toLowerCase()}`}
              onCancel={() => setSelection(null)}
              onSend={async (body) => {
                await create(selection.from, selection.to, body);
                setSelection(null);
              }}
            />
          ))
        }
      />
    </>
  );
}

/**
 * Reads again the shown changes and review views, which give the Reviewed marks. A mark that
 * landed can be cleared at once by new commits, so the box shows what this read gives.
 */
function refetchReviewed(queryClient: QueryClient, root: string): Promise<void> {
  return queryClient.refetchQueries({
    type: 'active',
    predicate: ({ queryKey }) =>
      queryKey[0] === keys.review('')[0] ||
      // The other folders of the Changes tab load on their own, and the mark is not in them.
      (queryKey[0] === keys.changes('')[0] && (queryKey[2] ?? root) === root),
  });
}

/**
 * A box that marks every file of a group reviewed, or none. It shows a partly reviewed group
 * as mixed, with a count, and the click at once, until the daemon reports the files.
 */
function GroupReview({ workspace, change }: { workspace: Workspace; change: Change }) {
  const review = useAction();
  const setReviewed = use(SetReviewedContext);
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<boolean | null>(null);
  const count = change.files.filter((file) => file.reviewed).length;
  const all = count === change.files.length;
  if (pending !== null && (pending ? all : count === 0)) setPending(null);
  const checked = pending ?? all;
  const mixed = pending === null && count > 0 && !all;
  const setGroup = (to: boolean) => {
    if (review.busy) return;
    setPending(to);
    void review
      .run(async () => {
        for (const file of change.files) {
          if (file.reviewed === to) continue;
          await setReviewed({
            sessionId: workspace.sessionId,
            root: workspace.root,
            path: file.path,
            reviewed: to,
          });
        }
        await refetchReviewed(queryClient, workspace.root);
      })
      .then(() => setPending(null));
  };
  return (
    <div className={styles.groupReview}>
      <label className={styles.reviewed}>
        <input
          type="checkbox"
          className={styles.checkbox}
          checked={checked}
          aria-checked={mixed ? 'mixed' : checked}
          aria-disabled={review.busy}
          ref={(box) => {
            if (box) box.indeterminate = mixed;
          }}
          onChange={() => setGroup(!checked)}
        />
        Whole group reviewed
        {mixed && (
          <span className={styles.muted}>
            {count} of {change.files.length}
          </span>
        )}
      </label>
      <ErrorText error={review.error} />
    </div>
  );
}

interface FileViewProps {
  workspace: Workspace;
  change: Change;
  file: ChangeFile;
  threads: Thread[];
  mode: ViewMode;
  onModeChange: (mode: ViewMode) => void;
  focusedThread: number | null;
  onOpenTest: (testPath: string) => void;
  visible?: boolean;
  targetLine?: number;
  /** Set when the file is a test of a changed code file: the agent's notes and the way back. */
  testOf?: { codePath: string; notes: LineNote[]; onBack: () => void };
  /** Set when the caller shows the `FileDescription` itself. */
  withoutDescription?: boolean;
  /**
   * More blocks under a line of the new file, after its threads. Return null for a line
   * without any, so that the line keeps its render.
   */
  renderLineExtras?: (path: string, line: number) => ReactNode;
  /** The kind of comment that each commented line has, for the bar beside it. */
  lineMarks?: ReadonlyMap<number, CommentKind>;
  /** The form under selected lines, in place of the comment field. `close` clears the selection. */
  renderLineForm?: (path: string, range: LineRange, close: () => void) => ReactNode;
}

const roleLabel = {
  core: null,
  generated: 'generated',
  mechanical: 'mechanical',
  test: 'test',
} as const;

function OpenExternally({
  workspace: { sessionId, root },
  path,
}: {
  workspace: Workspace;
  path: string;
}) {
  const viewer = use(ViewerContext) ?? sessionId;
  return (
    <Button size="sm" onClick={() => void bridge().openPath(viewer, `${root}/${path}`)}>
      Open externally
    </Button>
  );
}

export function FileFallback({
  workspace,
  path,
  error,
  message,
}: {
  workspace: Workspace;
  path: string;
  error: Error | null;
  message: string;
}) {
  if (error && !isFileTooLarge(error, path)) return <ErrorText error={error.message} />;
  return (
    <div>
      <p className={styles.muted}>{error?.message ?? message}</p>
      <OpenExternally workspace={workspace} path={path} />
    </div>
  );
}

/** What the change of `file` does, and what the agent says about the file. */
export function FileDescription({
  workspace,
  change,
  file,
}: Pick<FileViewProps, 'workspace' | 'change' | 'file'>) {
  return (
    <header className={styles.changeBox} data-part>
      <div className={styles.changeHead}>
        <div className={styles.changeTitle}>{change.title}</div>
        {change.kind !== 'landed' && !workspace.detailsPending && (
          <GroupReview workspace={workspace} change={change} />
        )}
      </div>
      <p className={styles.changeSummary}>{change.summary}</p>
      {file.note && (
        <p className={styles.fileNote}>
          <span className={file.noteBy === 'agent' ? styles.agentName : styles.muted}>
            {file.noteBy === 'agent' ? 'Agent' : 'sessionhub'}:
          </span>{' '}
          {file.note}
        </p>
      )}
    </header>
  );
}

/** One changed file: its change, its diff or whole content, its comments and its tests. */
export function FileView({
  workspace,
  change,
  file,
  threads,
  mode,
  onModeChange,
  focusedThread,
  onOpenTest,
  visible = true,
  targetLine,
  testOf,
  withoutDescription = false,
  renderLineExtras,
  lineMarks,
  renderLineForm,
}: FileViewProps) {
  const summary = workspace.diff.find((candidate) => candidate.path === file.path);
  const viewer = use(ViewerContext);
  const reader = use(SharedFileContext);
  const readBase = summary?.status === 'deleted';
  const source = use(FileSourceContext);
  // For a deleted file, `content` is the old content, which only the whole-file view shows.
  const read = useFile(
    workspace.sessionId,
    workspace.root,
    readBase && !source.readsBase ? null : file.path,
    visible,
    readBase ? 'base' : 'head',
    summary?.symlink ? undefined : summary?.patchVersion,
  );
  const patch = useChangePatch(
    viewer ?? workspace.sessionId,
    workspace.root,
    file.path,
    summary,
    visible,
    read,
    mode === 'file',
  );
  const diff = patch.data ?? summary;
  const deleted = diff?.status === 'deleted';
  const { error } = read;
  const content = summary?.patchVersion ? patch.content : (read.data ?? null);
  const previousSource = read.data === undefined && content !== null;
  const refreshError = patch.error ?? (previousSource ? error : null);
  const oversizedFile = mode === 'file' && isFileTooLarge(error, file.path);
  const noPreview =
    diff?.binary ||
    (oversizedFile && !previousSource) ||
    (diff?.tooLarge && (mode === 'diff' || (error !== null && !previousSource)));
  const local = !deleted && source === filesSource;
  const externalFallback = noPreview && local && (content !== null || error !== null);
  const unavailable = externalFallback || diff?.binary || (diff?.tooLarge && mode === 'diff');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Kept here, so that the diff shows the draft's line after a switch from the whole file.
  const [selection, setSelection] = useState<LineRange | null>(null);
  const lines = useMemo(
    () => (content === null || diff?.binary ? null : splitLines(content)),
    [content, diff?.binary],
  );
  const showFile = mode === 'file' && lines !== null;
  const uncovered = !showFile && !noPreview ? uncoveredLineCount(file) : 0;
  const rows = useMemo(() => {
    if (showFile) return deleted ? deletedFileRows(lines) : fileRows(lines);
    return diffRows(diff?.hunks ?? [], deleted ? null : lines, expanded, selection?.to ?? null);
  }, [showFile, lines, deleted, diff, expanded, selection?.to]);
  const role = roleLabel[file.role];
  const review = useAction();
  const storeReviewed = use(SetReviewedContext);
  const queryClient = useQueryClient();
  // The box shows the click at once, until the daemon reports the new value or a change from elsewhere.
  const [pendingReview, setPendingReview] = useState<{ from: boolean; to: boolean } | null>(null);
  const reviewed =
    pendingReview && pendingReview.from === file.reviewed ? pendingReview.to : file.reviewed;
  if (pendingReview && file.reviewed === pendingReview.to) setPendingReview(null);
  const setReviewed = (to: boolean) => {
    if (review.busy) return;
    setPendingReview({ from: file.reviewed, to });
    void review
      .run(async () => {
        await storeReviewed({
          sessionId: workspace.sessionId,
          root: workspace.root,
          path: file.path,
          reviewed: to,
        });
        await refetchReviewed(queryClient, workspace.root);
      })
      .then(() => setPendingReview(null));
  };

  return (
    <article className={styles.file} aria-busy={patch.isFetching || read.isFetching || undefined}>
      {!withoutDescription && <FileDescription workspace={workspace} change={change} file={file} />}
      <div className={styles.fileHeader} data-part>
        {testOf && (
          <Button size="sm" variant="ghost" onClick={testOf.onBack}>
            <Icon name="back" size={13} /> Back to {basename(testOf.codePath)}
          </Button>
        )}
        <code className={styles.filePath}>{file.path}</code>
        {role && <Badge {...(file.foldReason ? { title: file.foldReason } : {})}>{role}</Badge>}
        {summary && <DiffStat additions={summary.additions} deletions={summary.deletions} />}
        {uncovered > 0 && (
          <span className={styles.coverageKey}>
            {plural(uncovered, 'uncovered line')}
            {workspace.coverageStale && ' (out of date)'}
          </span>
        )}
        <div className={styles.segmented} role="group" aria-label="View">
          <button type="button" aria-pressed={mode === 'diff'} onClick={() => onModeChange('diff')}>
            Diff
          </button>
          <button
            type="button"
            aria-pressed={mode === 'file'}
            disabled={deleted && lines === null}
            onClick={() => onModeChange('file')}
          >
            Whole file
          </button>
        </div>
        <label className={styles.reviewed}>
          <input
            type="checkbox"
            className={styles.checkbox}
            checked={reviewed}
            aria-disabled={review.busy}
            onChange={(event) => setReviewed(event.target.checked)}
          />
          Reviewed
        </label>
      </div>
      <ErrorText error={review.error} />
      <ErrorText
        error={
          refreshError && patch.data
            ? `Showing the last loaded ${mode}. ${refreshError.message}`
            : (refreshError?.message ?? null)
        }
      />
      {local && oversizedFile && !noPreview && (
        <OpenExternally workspace={workspace} path={file.path} />
      )}
      {patch.isFetching && <p className={styles.muted}>Loading diff…</p>}
      {unavailable &&
        threads.map((thread) => (
          <ThreadBlock key={thread.id} thread={thread} focused={thread.id === focusedThread} />
        ))}
      {externalFallback ? (
        <FileFallback
          workspace={workspace}
          path={file.path}
          error={error}
          message={
            diff?.binary ? 'This file has no diff preview.' : 'This change is too large to show.'
          }
        />
      ) : diff?.binary ? (
        <p className={styles.muted}>A binary file changed.</p>
      ) : diff?.tooLarge && mode === 'diff' ? (
        <p className={styles.muted}>This change is too large to show.</p>
      ) : summary?.patchVersion && !patch.data ? (
        <FocusedDiscussion threads={threads} focusedThread={focusedThread} />
      ) : (
        <CommentableCode
          key={`${workspace.root}/${file.path}`}
          sessionId={workspace.sessionId}
          root={workspace.root}
          path={file.path}
          rows={rows}
          visible={visible}
          targetLine={targetLine}
          content={deleted ? null : content}
          threads={threads}
          focusedThread={focusedThread}
          selection={selection}
          onSelectionChange={setSelection}
          uncovered={file.uncovered}
          {...(renderLineExtras ? { renderLineExtras } : {})}
          {...(lineMarks ? { lineMarks } : {})}
          {...(renderLineForm ? { renderLineForm } : {})}
          {...(testOf ? { notes: testOf.notes } : {})}
          onExpandGap={(from, to) => setExpanded(new Set([...expanded, gapKey(from, to)]))}
          onRead={
            local && reader && isMarkdownFile(file.path)
              ? () => reader.open({ path: `${workspace.root}/${file.path}`, line: null })
              : undefined
          }
          {...(deleted && lines === null ? {} : { onShowWholeFile: () => onModeChange('file') })}
        />
      )}
      <TestsDrawer workspace={workspace} file={file} onOpenTest={onOpenTest} />
    </article>
  );
}

function FocusedDiscussion({
  threads,
  focusedThread,
}: {
  threads: Thread[];
  focusedThread: number | null;
}) {
  const thread = threads.find((item) => item.id === focusedThread);
  return thread ? <ThreadBlock thread={thread} focused canReply={false} /> : null;
}

interface TestFileViewProps {
  workspace: Workspace;
  testPath: string;
  notes: LineNote[];
  threads: Thread[];
  backLabel: string;
  onBack: () => void;
  focusedThread: number | null;
  visible?: boolean;
  targetLine?: number;
  lineMarks?: FileViewProps['lineMarks'];
}

/** A test file in full, with the agent's line for each test, open to comments. */
export function TestFileView({
  workspace,
  testPath,
  notes,
  threads,
  backLabel,
  onBack,
  focusedThread,
  visible = true,
  targetLine,
  lineMarks,
}: TestFileViewProps) {
  const {
    data: content = null,
    error,
    isFetching,
  } = useFile(workspace.sessionId, workspace.root, testPath, visible);
  const rows = useMemo(() => (content === null ? [] : fileRows(splitLines(content))), [content]);
  const [selection, setSelection] = useState<LineRange | null>(null);
  return (
    <article className={styles.file} aria-busy={isFetching || undefined}>
      <div className={styles.fileHeader} data-part>
        <Button size="sm" variant="ghost" onClick={onBack}>
          <Icon name="back" size={13} /> Back to {backLabel}
        </Button>
        <code className={styles.filePath}>{testPath}</code>
      </div>
      {error ? (
        <>
          <p className={styles.muted}>{error.message}</p>
          <FocusedDiscussion threads={threads} focusedThread={focusedThread} />
        </>
      ) : (
        <CommentableCode
          sessionId={workspace.sessionId}
          root={workspace.root}
          path={testPath}
          rows={rows}
          visible={visible}
          targetLine={targetLine}
          content={content}
          threads={threads}
          focusedThread={focusedThread}
          notes={notes}
          selection={selection}
          onSelectionChange={setSelection}
          {...(lineMarks ? { lineMarks } : {})}
        />
      )}
    </article>
  );
}
