import { useNavigationDetail } from '../../navigation.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  Change,
  ChangeFile,
  LineNote,
  ChangesView as View,
  Thread,
  Workspace,
} from '@sessionhub/protocol';
import { keys, useChanges, useFile } from '../../api/queries.ts';
import { ErrorText } from '../../components/ErrorText.tsx';
import { SkeletonRows } from '../../components/Skeleton.tsx';
import { WidthResizer, useStoredWidth, type WidthBounds } from '../../components/WidthResizer.tsx';
import { basename } from '../../components/format.ts';
import { useParts } from '../../keys/useParts.ts';
import { FileNav, type FileRef } from './FileNav.tsx';
import { FileFallback, FileView, TestFileView, type ViewMode } from './FileView.tsx';
import { findFocusedThread, type ThreadFocus } from './focus.ts';
import { inReviewOrder, isFinished, isLanded, underClosedHeadings } from './review-order.ts';
import { ReplyDrafts, ThreadBlock } from './ThreadBlock.tsx';
import { fileKey, noThreads, ViewerContext } from './threads.ts';
import styles from './Changes.module.css';
import { isWindowsPath, normalizeAbsolutePath, pathBelow } from '@sessionhub/protocol';

interface Located {
  workspace: Workspace;
  change: Change;
  file: ChangeFile;
}

function locate(view: View, ref: FileRef | null): Located | null {
  if (!ref) return null;
  for (const workspace of view.workspaces) {
    if (workspace.root !== ref.root) continue;
    for (const change of workspace.changes) {
      const file = change.files.find((candidate) => candidate.path === ref.path);
      if (file) return { workspace, change, file };
    }
  }
  return null;
}

function relativePath(root: string, path: string): string {
  const plain = isWindowsPath(root) ? path.replaceAll('\\', '/') : path;
  return plain.replace(/^\.\//, '');
}

/** The path of the changed file that `path` names. On Windows, case does not count. */
function changedPath(workspace: Workspace, path: string): string | null {
  const paths = workspace.changes.flatMap((change) => change.files.map((file) => file.path));
  if (paths.includes(path)) return path;
  if (!isWindowsPath(workspace.root)) return null;
  return paths.find((candidate) => candidate.toLowerCase() === path.toLowerCase()) ?? null;
}

/**
 * Absolute links belong to the deepest containing workspace. A relative link prefers
 * a changed file in any workspace, then a file in the first workspace.
 */
function fileAt(view: View, path: string): FileRef | null {
  if (path.startsWith('/') || isWindowsPath(path)) {
    const absolute = normalizeAbsolutePath(path);
    let owner: FileRef | null = null;
    for (const workspace of view.workspaces) {
      const relative = pathBelow(workspace.root, absolute);
      if (relative === null || (owner && owner.root.length >= workspace.root.length)) continue;
      owner = { root: workspace.root, path: changedPath(workspace, relative) ?? relative };
    }
    return owner;
  }
  for (const workspace of view.workspaces) {
    const relative = relativePath(workspace.root, path);
    const changed = changedPath(workspace, relative);
    if (changed !== null) return { root: workspace.root, path: changed };
  }
  const workspace = view.workspaces[0];
  return workspace ? { root: workspace.root, path: relativePath(workspace.root, path) } : null;
}

/**
 * The file that the tab opens at: the first one in the order of the file list, but work that the
 * base branch does not have before a folder without a pull request that landed. While a folder
 * that comes before it still loads, `waitsFor` is the root of that folder.
 */
function firstFile(
  view: View,
  failed: (root: string) => boolean,
): { file: FileRef | null; waitsFor?: string } {
  let landed: FileRef | null = null;
  for (const workspace of inReviewOrder(view.workspaces)) {
    if (landed && (workspace.containedIn || isFinished(workspace))) break;
    if (workspace.filesPending) {
      if (failed(workspace.root)) continue;
      return { file: null, waitsFor: workspace.root };
    }
    const file = workspace.changes[0]?.files[0];
    if (!file) continue;
    const ref = { root: workspace.root, path: file.path };
    if (workspace.pullRequest || !isLanded(workspace)) return { file: ref };
    landed ??= ref;
  }
  return { file: landed };
}

/** The folders that decide where `focus` leads. */
function foldersFor(view: View, focus: ThreadFocus): string[] {
  if (!focus.path) {
    const thread = findFocusedThread(view.threads, focus);
    return thread ? [thread.root] : [];
  }
  if (!focus.path.startsWith('/') && !isWindowsPath(focus.path))
    return view.workspaces.map(({ root }) => root);
  const file = fileAt(view, focus.path);
  return file ? [file.root] : [];
}

const FILE_LINES = ['34%', '58%', '46%', '71%', '40%', '63%', '52%', '30%'];
const FILE_ROWS = ['62%', '84%', '73%', '55%'];

const FileSkeleton = () => (
  <div className={styles.skeletonFile}>
    <SkeletonRows label="Loading the file" widths={FILE_LINES} />
  </div>
);

/** The changed file that a test is linked to, with the agent's notes on that test. */
function codeOf(view: View, ref: FileRef): { file: ChangeFile; notes: LineNote[] } | null {
  const owner = testOwner(view, ref);
  return owner ? { file: owner.located.file, notes: owner.notes } : null;
}

/** The test file a path belongs to, when the path is a test linked to a changed file. */
function testOwner(
  view: View,
  ref: FileRef,
): { located: Located; notes: ChangeFile['tests'][number]['notes'] } | null {
  for (const workspace of view.workspaces) {
    if (workspace.root !== ref.root) continue;
    for (const change of workspace.changes) {
      for (const file of change.files) {
        const test = file.tests.find((link) => link.testPath === ref.path);
        if (test) return { located: { workspace, change, file }, notes: test.notes };
      }
    }
  }
  return null;
}

const FILE_LIST_WIDTH: WidthBounds = { min: 200, max: 640, default: 300 };

/** Remembers the width of the file list for the next time the view opens. */
const FILE_LIST_WIDTH_KEY = 'sessionhub.changesFileListWidth';

function PreviewText({ text, line }: { text: string; line: number | undefined }) {
  if (!line || line < 1) return text;
  let start = 0;
  for (let n = 1; n < line; n++) {
    const newline = text.indexOf('\n', start);
    if (newline < 0) return text;
    start = newline + 1;
  }
  const newline = text.indexOf('\n', start);
  const end = newline < 0 ? text.length : newline;
  return (
    <>
      {text.slice(0, start)}
      <span data-line={line}>{text.slice(start, end)}</span>
      {text.slice(end)}
    </>
  );
}

function FilePreview({
  workspace,
  path,
  visible,
  line,
}: {
  workspace: Workspace;
  path: string;
  visible: boolean;
  line: number | undefined;
}) {
  const { data, error } = useFile(workspace.sessionId, workspace.root, path, visible);
  if (!visible) return null;
  if (error || data?.includes('\0')) {
    return (
      <FileFallback
        workspace={workspace}
        path={path}
        error={error}
        message="This binary file has no text preview."
      />
    );
  }
  if (data == null) return null;
  return (
    <pre className={styles.preview}>
      <PreviewText text={data} line={line} />
    </pre>
  );
}

/**
 * Shows the session’s changes in groups. The list of open comments also
 * reaches threads in folded groups and files that no longer have a diff.
 */
export function ChangesView({
  sessionId,
  focus,
  onFocusHandled,
  visible = true,
}: {
  sessionId: string;
  focus: ThreadFocus | null;
  /** False while the tab is hidden: the view then keeps its state and stops refetching. */
  visible?: boolean;
  /** Called once the view has moved to `focus`, so the owner can drop the request. */
  onFocusHandled?: () => void;
}) {
  const [selected, setSelected] = useState<(FileRef & { preview?: ThreadFocus }) | null>(null);
  // The folders that the owner opened, or that a link or a restored file needs, the newest first.
  const [wanted, setWanted] = useState<string[]>([]);
  const want = (roots: string[]) =>
    setWanted((before) => {
      const added = roots.filter((root) => !before.includes(root));
      return added.length > 0 ? [...added, ...before] : before;
    });
  const {
    data: view,
    error,
    folderError,
    isSettled,
    isShown,
  } = useChanges(
    sessionId,
    visible,
    selected ? [selected.root, ...wanted] : wanted,
    underClosedHeadings,
  );
  const queryClient = useQueryClient();
  const [fileListWidth, setFileListWidth] = useStoredWidth(FILE_LIST_WIDTH_KEY, FILE_LIST_WIDTH);
  const [mode, setMode] = useState<ViewMode>('diff');
  const [testPath, setTestPath] = useState<string | null>(null);
  const [focusedThread, setFocusedThread] = useState<number | null>(null);
  // A comment that the owner picked, whose folder still loads.
  const [threadToOpen, setThreadToOpen] = useState<Thread | null>(null);
  const [handledFocus, setHandledFocus] = useState<number | null>(null);
  const [scrollTarget, setScrollTarget] = useState<
    { threadId: number } | { line: number; preview: boolean } | null
  >(null);
  const mainScroller = useRef<HTMLDivElement>(null);
  // Shift and an arrow move between the file list and the parts of the open file.
  const layout = useRef<HTMLDivElement>(null);
  useParts(layout);
  // A comment or a link can lead to the file that is open already, while its groups are folded.
  const [reveal, setReveal] = useState(0);
  // One array per file, kept while the threads stay the same, so unchanged code lines skip a render.
  const threadsByFile = useMemo(() => {
    const byFile = new Map<string, Thread[]>();
    for (const thread of view?.threads ?? []) {
      const key = fileKey(thread.root, thread.path);
      byFile.set(key, [...(byFile.get(key) ?? []), thread]);
    }
    return byFile;
  }, [view?.threads]);

  const openThread = (view: View, thread: Thread) => {
    // A changed test opens with its own diff. An unchanged test opens from the file it tests.
    const owner = locate(view, thread) ? null : testOwner(view, thread);
    setSelected(
      owner
        ? { root: owner.located.workspace.root, path: owner.located.file.path }
        : { root: thread.root, path: thread.path },
    );
    setTestPath(owner ? thread.path : null);
    setFocusedThread(thread.id);
    setScrollTarget({ threadId: thread.id });
    setReveal((count) => count + 1);
  };

  // Only a new request moves and scrolls the view. Later data updates keep the owner's place.
  // Data from while the view was hidden can lack the thread, so the request waits for its refetch
  // to settle. A failed refetch uses up the request, so the view does not jump much later.
  const newFocus = view && focus && handledFocus !== focus.nonce ? focus : null;
  const focusFolders = newFocus ? foldersFor(view!, newFocus) : [];
  const first = view && !selected ? firstFile(view, (root) => !!folderError(root)) : null;
  const missing = [...focusFolders, selected?.root, first?.waitsFor].filter(
    (root): root is string =>
      root !== undefined &&
      !wanted.includes(root) &&
      !!view?.workspaces.some((workspace) => workspace.root === root && workspace.filesPending),
  );
  if (missing.length > 0) want(missing);
  if (view && newFocus && isSettled() && focusFolders.every(isSettled)) {
    const focus = newFocus;
    setHandledFocus(focus.nonce);
    const file = focus.path ? fileAt(view, focus.path) : null;
    const thread = focus.path ? null : findFocusedThread(view.threads, focus);
    if (file) {
      const changed = locate(view, file);
      setSelected({ ...file, preview: focus });
      setTestPath(null);
      setFocusedThread(null);
      setScrollTarget(focus.line !== undefined ? { line: focus.line, preview: !changed } : null);
      setReveal((count) => count + 1);
    } else if (thread) {
      openThread(view, thread);
    }
  }

  const isLoading = (root: string) =>
    !folderError(root) &&
    !!view?.workspaces.some((workspace) => workspace.root === root && workspace.filesPending);
  // A pick of the owner ends an older request, so a request beside the picked comment is newer.
  if (newFocus && threadToOpen) setThreadToOpen(null);
  else if (view && threadToOpen && !isLoading(threadToOpen.root)) {
    setThreadToOpen(null);
    openThread(view, threadToOpen);
  }
  /** Drops a comment or a link whose folder still loads, because the owner goes elsewhere. */
  const dropWaiting = () => {
    setThreadToOpen(null);
    if (focus) setHandledFocus(focus.nonce);
  };

  useEffect(() => {
    if (handledFocus !== null) onFocusHandled?.();
  }, [handledFocus, onFocusHandled]);

  const currentFile: typeof selected = selected ?? first?.file ?? null;
  const settled = isSettled(currentFile?.root);
  useEffect(() => {
    if (!visible || !settled || !scrollTarget) return;
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      // In a test file, and in the whole-file view for a line that the diff hides, the thread shows
      // above the code until the file loads, and then it moves into the code.
      // The patch request can finish a frame before React renders the lines.
      if (
        !isShown(currentFile?.root) ||
        queryClient.isFetching({ queryKey: keys.allFiles }) > 0 ||
        mainScroller.current?.querySelector('article[aria-busy="true"]')
      ) {
        frame = requestAnimationFrame(attempt);
        return;
      }
      const element =
        'threadId' in scrollTarget
          ? mainScroller.current?.querySelector<HTMLElement>(`#thread-${scrollTarget.threadId}`)
          : mainScroller.current?.querySelector<HTMLElement>(`[data-line="${scrollTarget.line}"]`);
      if (element) {
        if (
          'threadId' in scrollTarget &&
          document.activeElement?.matches(`[data-comment-link="${scrollTarget.threadId}"]`)
        )
          element.focus({ preventScroll: true });
        element.scrollIntoView({ block: 'center' });
      }
      // A line that the diff hides shows in the whole file, which loads and then scrolls.
      if (!element && 'line' in scrollTarget && !scrollTarget.preview && mode === 'diff') {
        setMode('file');
        return;
      }
      // A later file load must not scroll to a thread that disappeared.
      if (element || ++tries >= 120) setScrollTarget(null);
      else frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [scrollTarget, queryClient, isShown, currentFile?.root, mode, visible, settled]);

  // Keep the open file and any draft if the landed check moves it to another group, or if another
  // folder that arrives comes before it.
  if (
    !selected &&
    currentFile &&
    !focus &&
    view?.workspaces.some((workspace) => workspace.detailsPending || workspace.filesPending)
  )
    setSelected(currentFile);
  const remember = useNavigationDetail(
    visible ? { kind: 'changes', file: currentFile, mode, testPath, thread: focusedThread } : null,
    (saved) => {
      const missing =
        view &&
        saved.file &&
        !saved.file.preview &&
        !view.workspaces.some(
          ({ root, filesPending }) => filesPending && root === saved.file!.root,
        ) &&
        !locate(view, saved.file) &&
        !threadsByFile.has(fileKey(saved.file.root, saved.file.path));
      setSelected(missing ? null : saved.file);
      setMode(saved.mode);
      setTestPath(missing ? null : saved.testPath);
      setFocusedThread(saved.thread);
      setScrollTarget(null);
    },
  );
  if (!view)
    return error ? (
      <p className={styles.empty}>{error.message}</p>
    ) : (
      <div className={styles.view}>
        <div
          className={styles.layout}
          style={{ gridTemplateColumns: `${fileListWidth}px minmax(0, 1fr)` }}
        >
          <div className={styles.nav}>
            <SkeletonRows label="Loading the changes" widths={FILE_ROWS} />
          </div>
          <FileSkeleton />
        </div>
      </div>
    );

  const ref = currentFile;
  const located = locate(view, ref);
  const refFolder = view.workspaces.find((workspace) => workspace.root === ref?.root);
  const threadsOf = (root: string, path: string) =>
    threadsByFile.get(fileKey(root, path)) ?? noThreads;
  const select = (file: FileRef, record = true) => {
    if (record && (file.path !== ref?.path || file.root !== ref?.root || testPath)) remember?.();
    setSelected(file);
    setTestPath(null);
    setFocusedThread(null);
    setScrollTarget(null);
    dropWaiting();
  };

  // A changed test, open on its own, with the agent's notes and a way back to its code file.
  const code = located
    ? codeOf(view, { root: located.workspace.root, path: located.file.path })
    : null;
  const openTest = (path: string) => {
    if (located && locate(view, { root: located.workspace.root, path }))
      select({ root: located.workspace.root, path });
    else {
      remember?.();
      setTestPath(path);
    }
  };

  let main;
  if (located && testPath) {
    const link = located.file.tests.find((test) => test.testPath === testPath);
    main = (
      <TestFileView
        key={`${located.workspace.root}/${testPath}`}
        workspace={located.workspace}
        testPath={testPath}
        notes={link?.notes ?? []}
        threads={threadsOf(located.workspace.root, testPath)}
        backLabel={basename(located.file.path)}
        visible={visible}
        targetLine={scrollTarget && 'line' in scrollTarget ? scrollTarget.line : undefined}
        onBack={() => {
          setTestPath(null);
          setScrollTarget(null);
        }}
        focusedThread={focusedThread}
      />
    );
  } else if (located) {
    main = (
      <FileView
        key={`${located.workspace.root}/${located.file.path}`}
        workspace={located.workspace}
        change={located.change}
        file={located.file}
        threads={threadsOf(located.workspace.root, located.file.path)}
        mode={mode}
        onModeChange={setMode}
        focusedThread={focusedThread}
        onOpenTest={openTest}
        visible={visible}
        targetLine={scrollTarget && 'line' in scrollTarget ? scrollTarget.line : undefined}
        {...(code
          ? {
              testOf: {
                codePath: code.file.path,
                notes: code.notes,
                onBack: () => select({ root: located.workspace.root, path: code.file.path }, false),
              },
            }
          : {})}
      />
    );
  } else if (refFolder?.filesPending ? !folderError(refFolder.root) : first?.waitsFor) {
    main = <FileSkeleton />;
  } else if (ref && refFolder?.filesPending) {
    main = <p className={styles.empty}>{folderError(ref.root)?.message}</p>;
  } else if (ref) {
    const preview = selected?.preview;
    const workspace = refFolder;
    main = (
      <article className={styles.file}>
        <div className={styles.fileHeader}>
          <code className={styles.filePath}>{ref.path}</code>
        </div>
        <p className={styles.muted}>This file has no changes now.</p>
        {workspace && preview && (
          <FilePreview
            key={preview.nonce}
            workspace={workspace}
            path={ref.path}
            visible={visible}
            line={preview.line}
          />
        )}
        {threadsOf(ref.root, ref.path).map((thread) => (
          <ThreadBlock key={thread.id} thread={thread} focused={thread.id === focusedThread} />
        ))}
      </article>
    );
  } else {
    main = <p className={styles.empty}>The session has no changes to show right now.</p>;
  }

  // An empty file list has nothing to make room for, and its handle would take the focus
  // that the keys give the empty view.
  const resizable = view.workspaces.length > 0;
  return (
    <ViewerContext value={sessionId}>
      <div ref={layout} className={styles.view} data-tour="session-changes">
        <div
          className={styles.layout}
          style={{
            gridTemplateColumns: resizable
              ? `${fileListWidth}px auto minmax(0, 1fr)`
              : `${fileListWidth}px minmax(0, 1fr)`,
          }}
        >
          <FileNav
            workspaces={view.workspaces}
            threads={view.threads}
            selected={located ? { root: located.workspace.root, path: located.file.path } : null}
            onSelect={select}
            onOpenThread={(thread) => {
              remember?.();
              want([thread.root]);
              dropWaiting();
              setThreadToOpen(thread);
            }}
            byPullRequest
            totals
            column
            reveal={reveal}
            folderError={folderError}
            expected={selected?.root ?? first?.waitsFor}
            onShow={want}
            onOpenFolder={dropWaiting}
            opensOther={!!newFocus || !!threadToOpen}
          />
          {resizable && (
            <WidthResizer
              label="File list width"
              width={fileListWidth}
              bounds={FILE_LIST_WIDTH}
              onWidth={setFileListWidth}
            />
          )}
          {/* A click in the file view focuses it, so the keys that scroll start there. */}
          <div
            ref={mainScroller}
            className={styles.main}
            data-tour="changes-file"
            tabIndex={-1}
            data-main-scroller
            data-part-column
            data-part
            data-part-self
          >
            <ErrorText error={error?.message ?? null} />
            <ReplyDrafts key={sessionId}>{main}</ReplyDrafts>
          </div>
        </div>
      </div>
    </ViewerContext>
  );
}
