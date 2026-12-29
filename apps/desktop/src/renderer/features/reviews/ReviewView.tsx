import { useNavigationDetail } from '../../navigation.ts';
import type { ReviewsPage } from './ReviewsView.tsx';
import { use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  RpcError,
  type HostReviewThread,
  type ReviewComment,
  type ReviewView as View,
  type Thread,
  type Workspace,
} from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { FileSourceContext, keys, reviewFileSource, useReview } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { useStoredWidth, WidthResizer, type WidthBounds } from '../../components/WidthResizer.tsx';
import { Composer } from '../../components/chat/Composer.tsx';
import { ReplySides, type ReplySide } from '../../components/chat/ReplySides.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import type { LineRange } from '../changes/CodeView.tsx';
import { ChangeTotals } from '../changes/ChangeTotals.tsx';
import { FileNav, nextInFolder, type FileRef } from '../changes/FileNav.tsx';
import { findFocusedThread, type ThreadFocus } from '../changes/focus.ts';
import { FileDescription, FileView, TestFileView, type ViewMode } from '../changes/FileView.tsx';
import { basename, plural } from '../../components/format.ts';
import { useParts } from '../../keys/useParts.ts';
import { rangeLabel, ThreadBlock } from '../changes/ThreadBlock.tsx';
import {
  CreateThreadContext,
  SetReviewedContext,
  noThreads,
  ThreadLookContext,
  ViewerContext,
  type CommentKind,
  type CreateThread,
  type SetReviewed,
  type ThreadLook,
} from '../changes/threads.ts';
import changesStyles from '../changes/Changes.module.css';
import {
  ChangedCodeComments,
  CommentBlock,
  commentElementId,
  lineComments,
} from './ReviewComments.tsx';
import { ReviewContext, useReviewState, type ReviewState } from './reviewState.ts';
import { ReviewHeader } from './ReviewHeader.tsx';
import { HostThreadBlock, hostThreadElementId } from './HostThread.tsx';
import { editName, useKeptTexts } from './keptTexts.ts';
import { NewReviewList } from './NewReviewList.tsx';
import { OverallPage } from './OverallPage.tsx';
import {
  codeThreads,
  concernItems,
  concernThreads,
  countOf,
  linesOfThread,
  nextToDecide,
  type DraftEntry,
} from './review.ts';
import { SubmitBar } from './SubmitBar.tsx';
import { useUnsavedField } from './unsaved.ts';
import { canFollow, setWriting, useWriting } from './writing.ts';
import { Advice } from './Finding.tsx';
import concernStyles from './Concerns.module.css';
import styles from './ReviewView.module.css';

const lineKey = (path: string, line: number) => `${path}:${line}`;

/** A review comment takes one line as `fromLine: null`. */
const linesOf = (range: { from: number; to: number }) => ({
  fromLine: range.from === range.to ? null : range.from,
  toLine: range.to,
});

/**
 * True when every line of `range` is on the new side of one hunk of the file `path` in the
 * diff of the review, as GitHub takes a review comment.
 */
function inOneHunk(view: View, path: string, range: LineRange): boolean {
  const file = view.workspace.diff.find((each) => each.path === path);
  return (
    !!file &&
    !file.binary &&
    file.hunks.some(
      (hunk) => hunk.newStart <= range.from && range.to < hunk.newStart + hunk.newLines,
    )
  );
}

const FILE_LIST_WIDTH: WidthBounds = { min: 200, max: 640, default: 300 };
const FILE_LIST_WIDTH_KEY = 'sessionhub.reviewFileListWidth';

const conversations = {
  tone: 'private' as const,
  title: (count: number) => `${plural(count, 'open conversation')} with the agent`,
};

/** Lists the concerns that need the owner above the files. It starts folded. */
function NeedsYou({
  view,
  onOpen,
  onOpenPoint,
}: {
  view: View;
  onOpen: (thread: HostReviewThread) => void;
  /** Opens the concern `id`, which is not on a line. */
  onOpenPoint: (id: string) => void;
}) {
  const [listed, setListed] = useState(false);
  const waiting = concernItems(view).filter(({ concern }) => concern.group === 'needs_you');
  if (waiting.length === 0) return null;
  return (
    <div className={changesStyles.openComments} data-part>
      <button
        type="button"
        className={changesStyles.navFile}
        aria-expanded={listed}
        onClick={() => setListed(!listed)}
      >
        <Icon name="comment" size={14} />
        {countOf({ concerns: waiting.length }).label}
        <Icon name={listed ? 'up' : 'down'} size={12} />
      </button>
      {listed && (
        <ul className={concernStyles.needsYou}>
          {waiting.map(({ concern: { id }, thread, point }) => (
            <li key={id}>
              <button
                type="button"
                className={changesStyles.commentLink}
                onClick={() => (thread ? onOpen(thread) : onOpenPoint(id))}
              >
                <span className={concernStyles.preview}>
                  {thread ? thread.comments[0]?.body : point.text}
                </span>
                <span className={changesStyles.navCount}>
                  {thread
                    ? [basename(thread.path), linesOfThread(thread)].filter(Boolean).join(' · ')
                    : 'Whole pull request'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The review with only the comments that Changes shows: the ones of the new review while the
 * owner writes, with the concerns when `earlier` is true, else the ones that are on GitHub. A
 * thread with a draft reply belongs to both.
 */
function partOf(view: View, writing: boolean, earlier: boolean): View {
  if (!writing)
    return { ...view, comments: view.comments.filter((comment) => comment.replyTo !== null) };
  if (earlier) return view;
  const answered = new Set(
    view.comments.filter(({ state }) => state === 'draft').map(({ replyTo }) => replyTo),
  );
  const hidden = new Set(view.concerns?.map(({ id }) => id).filter((id) => !answered.has(id)));
  return {
    ...view,
    hostThreads: view.hostThreads.filter(({ id }) => !hidden.has(id)),
    concerns: view.concerns?.filter(({ id }) => !hidden.has(id)),
  };
}

interface FileCount {
  concerns: number;
  suggestions: number;
  review: number;
}
const noCount: FileCount = { concerns: 0, suggestions: 0, review: 0 };

/** What waits for the owner in a file, and the comments in the owner's review. */
function FileCounts({ concerns, suggestions, review }: FileCount) {
  const waiting = countOf({ concerns, suggestions });
  return (
    <>
      {waiting.count > 0 && (
        <Badge tone="attention" label={waiting.label}>
          <Icon name="list" size={12} />
          {waiting.count}
        </Badge>
      )}
      {review > 0 && (
        <Badge tone="accent" label={`${plural(review, 'comment')} in your review`}>
          <Icon name="pullRequest" size={12} />
          {review}
        </Badge>
      )}
    </>
  );
}

/**
 * The kind of the comment on each line, by file. On a line with several comments, the one that
 * waits for the owner comes first: a suggestion, then the review, a conversation, and GitHub.
 */
function marksByFile(view: View) {
  const files = new Map<string, Map<number, CommentKind>>();
  const mark = (path: string, from: number | null, to: number | null, kind: CommentKind) => {
    if (to === null) return;
    const lines = files.get(path) ?? new Map<number, CommentKind>();
    for (let line = from ?? to; line <= to; line++) lines.set(line, kind);
    files.set(path, lines);
  };
  const groups = new Map(view.concerns?.map(({ id, group }) => [id, group]));
  for (const thread of view.hostThreads) {
    if (!thread.resolved && groups.get(thread.id) !== 'settled')
      mark(thread.path, thread.startLine, thread.line, 'host');
  }
  for (const thread of codeThreads(view))
    if (!thread.resolved && !thread.outdated)
      mark(thread.path, thread.fromLine, thread.toLine, 'private');
  const hosts = new Map(view.hostThreads.map((thread) => [thread.id, thread]));
  for (const comment of view.comments) {
    const thread = comment.replyTo === null ? undefined : hosts.get(comment.replyTo);
    if (thread && comment.state === 'draft')
      mark(thread.path, thread.startLine, thread.line, 'review');
  }
  const comments = lineComments(view).filter((comment) => !comment.outdated);
  for (const thread of view.hostThreads)
    if (groups.get(thread.id) === 'needs_you')
      mark(thread.path, thread.startLine, thread.line, 'suggestion');
  for (const state of ['draft', 'proposed'] as const)
    for (const comment of comments)
      if (comment.state === state)
        mark(
          comment.path,
          comment.fromLine,
          comment.toLine,
          state === 'draft' ? 'review' : 'suggestion',
        );
  return files;
}

const outdatedMessage = 'New commits arrived on the pull request. Pick the lines again.';
const markOutdatedMessage = 'New commits arrived on the pull request. Read the file again.';

const pathsOf = (workspace: Workspace): string[] =>
  workspace.changes.flatMap((change) => change.files.map((file) => file.path));

/** The workspace with only the files that changed since the owner's last review. */
function onlyChanged(workspace: Workspace, paths: string[]): Workspace {
  const changed = new Set(paths);
  return {
    ...workspace,
    changes: workspace.changes
      .map((change) => ({
        ...change,
        files: change.files.filter((file) => changed.has(file.path)),
      }))
      .filter((change) => change.files.length > 0),
  };
}

/**
 * Runs `send`, a request made at the head of the review of the session `sessionId`. When the
 * daemon answers that the head moved, it reads the review again and rejects with `message`.
 */
async function atHead<T>(
  queryClient: QueryClient,
  sessionId: string,
  send: () => Promise<T>,
  message = outdatedMessage,
): Promise<T> {
  try {
    return await send();
  } catch (failure) {
    if (failure instanceof RpcError && failure.code === 'outdated') {
      void queryClient.invalidateQueries({ queryKey: keys.review(sessionId) });
      throw new Error(message, { cause: failure });
    }
    throw failure;
  }
}

/** Adds a draft for lines picked at `view.head`, and refreshes the view when the head moved. */
function useAddDraft(view: View) {
  const queryClient = useQueryClient();
  return (path: string, range: LineRange, body: string, origin: 'you' | 'answer') =>
    atHead(queryClient, view.sessionId, () =>
      request('reviews.addDraft', {
        sessionId: view.sessionId,
        path,
        ...linesOf(range),
        head: view.head,
        body,
        origin,
      }),
    );
}

/**
 * The form under selected lines: a private question to the agent, or a comment for the review in
 * progress. Both sides share one text, so the owner can write first and then choose.
 */
function LineForm({
  view,
  path,
  range,
  writing,
  close,
  onPublic,
}: {
  view: View;
  path: string;
  range: LineRange;
  /** True while Changes shows the new review: the form then starts with a comment for it. */
  writing: boolean;
  close: () => void;
  /** Called with `close` once the form is a comment for the review, and with null after that. */
  onPublic: (close: (() => void) | null) => void;
}) {
  const { agent } = useReviewState();
  const [body, setBody] = useState('');
  const [dictating, setDictating] = useState(false);
  const draftable = inOneHunk(view, path, range);
  const [side, setSide] = useState<ReplySide>(writing && draftable ? 'public' : 'private');
  const addDraft = useAddDraft(view);
  const createThread = use(CreateThreadContext);
  const isPublic = side === 'public';
  useUnsavedField(view.sessionId, isPublic && (dictating || body.trim() !== ''));
  useEffect(() => {
    if (!isPublic) return;
    onPublic(close);
    return () => onPublic(null);
  }, [isPublic, onPublic, close]);
  const label = rangeLabel({ fromLine: range.from, toLine: range.to }).toLowerCase();
  return (
    <div className={styles.lineForm}>
      <ReplySides agent={agent} hostName="GitHub" side={side} onSide={setSide}>
        <Composer
          autoFocus
          value={body}
          onChange={setBody}
          onDictating={setDictating}
          sendable={!isPublic || draftable}
          placeholder={isPublic ? `Comment on ${label}` : `Ask ${agent} about ${label}`}
          sendLabel={isPublic ? 'Add to your review' : 'Ask'}
          hint={
            !isPublic
              ? `Only you and ${agent} can see this.`
              : draftable
                ? 'It goes out when you submit your review.'
                : 'GitHub takes review comments only on lines of the diff.'
          }
          onCancel={close}
          onSent={() => {
            if (isPublic) setWriting(view.sessionId, true);
            close();
          }}
          onSend={(text) =>
            isPublic
              ? addDraft(path, range, text, 'you')
              : createThread({
                  sessionId: view.sessionId,
                  root: view.workspace.root,
                  path,
                  fromLine: range.from,
                  toLine: range.to,
                  body: text,
                })
          }
        />
      </ReplySides>
    </div>
  );
}

/** Makes the last answer of the review session in a private thread a draft, open for editing. */
function TurnIntoComment({
  view,
  thread,
  onDraft,
}: {
  view: View;
  thread: Thread;
  onDraft: (id: number) => void;
}) {
  const action = useAction();
  const addDraft = useAddDraft(view);
  const answer = thread.messages.findLast((message) => message.author === 'agent');
  if (thread.outdated) return <Badge tone="attention">Outdated: the code changed</Badge>;
  if (!answer || thread.toLine === null) return null;
  const range = { from: thread.fromLine ?? thread.toLine, to: thread.toLine };
  return (
    <div className={styles.actions}>
      <Button
        size="sm"
        variant="ghost"
        aria-disabled={action.busy}
        onClick={() =>
          void action.run(async () => {
            const draft = await addDraft(thread.path, range, answer.body, 'answer');
            onDraft(draft.id);
          })
        }
      >
        Turn into a comment
      </Button>
      <ErrorText error={action.error} />
    </div>
  );
}

/**
 * The review of a pull request in a review session: the files of the pull request as the
 * session grouped them, with each kind of comment under its lines, and Submit of the review.
 */
export function ReviewView({
  sessionId,
  agent,
  visible = true,
  focus = null,
  onFocusHandled,
  onOpenReviews,
}: {
  sessionId: string;
  /** The name of the agent of the session, as the texts show it. */
  agent: string;
  /** False while the tab is hidden: the view then keeps its state. */
  visible?: boolean;
  /** A file or a private thread to show, as in the Changes tab. */
  focus?: ThreadFocus | null;
  /** Called once the view has moved to `focus`, so the owner can drop the request. */
  onFocusHandled?: () => void;
  /** Opens a page of the Reviews tab. */
  onOpenReviews?: (page: ReviewsPage) => void;
}) {
  const { data: view, error, isStale, isFetching } = useReview(sessionId, visible);
  const queryClient = useQueryClient();
  const [fileListWidth, setFileListWidth] = useStoredWidth(FILE_LIST_WIDTH_KEY, FILE_LIST_WIDTH);
  const [selected, setSelected] = useState<string | null>(null);
  // A linked test that the pull request does not change, open in full over its code file.
  const [testPath, setTestPath] = useState<string | null>(null);
  const [mode, setMode] = useState<ViewMode>('diff');
  const [editing, setEditing] = useState<number | null>(null);
  const texts = useKeptTexts();
  const { keepOnly } = texts;
  const comments = view?.comments;
  useEffect(() => {
    if (comments) keepOnly(comments.map(({ id }) => id));
  }, [comments, keepOnly]);
  const [seen, setSeen] = useState(comments);
  if (comments !== seen) {
    setSeen(comments);
    const has = (list: typeof comments) => list?.some(({ id }) => id === editing);
    if (has(seen) && !has(comments)) setEditing(null);
  }
  // Closes the form of a line comment that is not in the review yet, while one is open.
  const closeLineForm = useRef<(() => void) | null>(null);
  const holdLineForm = useCallback((close: (() => void) | null) => {
    closeLineForm.current = close;
  }, []);
  useUnsavedField(
    sessionId,
    !!view?.comments.some(({ id, state }) => state !== 'rejected' && texts.names.has(editName(id))),
  );
  const [changedOnly, setChangedOnly] = useState(false);
  const [handledFocus, setHandledFocus] = useState<number | null>(null);
  const [focusedThread, setFocusedThread] = useState<number | null>(null);
  const [scrollTarget, setScrollTarget] = useState<
    { threadId: number } | { line: number } | { hostThread: string } | { comment: number } | null
  >(null);
  const [openThreads, setOpenThreads] = useState<ReadonlySet<string>>();
  const writing = useWriting(sessionId, view);
  const [showEarlier, setShowEarlier] = useState(false);
  // The entry of the new review that the owner opened last. The overall comment has a page.
  const [entry, setEntry] = useState<DraftEntry | null>(null);
  const showsOverall = writing && entry === 'overall';
  // The page stays mounted after its first use, so that it keeps a text that is not saved.
  const [overallUsed, setOverallUsed] = useState(false);
  if (showsOverall && !overallUsed) setOverallUsed(true);
  const showsFile = visible && !showsOverall;
  const mainScroller = useRef<HTMLDivElement>(null);
  // Shift and an arrow move between the file list and the parts of the open file.
  const page = useRef<HTMLDivElement>(null);
  useParts(page);
  const [reveal, setReveal] = useState(0);
  const [entryReveal, setEntryReveal] = useState(0);

  useEffect(() => {
    if (handledFocus !== null) onFocusHandled?.();
  }, [handledFocus, onFocusHandled]);

  useEffect(() => {
    if (!visible || !scrollTarget) return;
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      // Until the file loads, the target is missing or sits in a place that it leaves.
      if (queryClient.isFetching({ queryKey: keys.allFiles }) > 0) {
        frame = requestAnimationFrame(attempt);
        return;
      }
      const element =
        'threadId' in scrollTarget
          ? document.getElementById(`thread-${scrollTarget.threadId}`)
          : 'hostThread' in scrollTarget
            ? document.getElementById(hostThreadElementId(scrollTarget.hostThread))
            : 'comment' in scrollTarget
              ? document.getElementById(commentElementId(scrollTarget.comment))
              : mainScroller.current?.querySelector(`[data-line="${scrollTarget.line}"]`);
      if (element)
        element.scrollIntoView({ block: 'hostThread' in scrollTarget ? 'start' : 'center' });
      // A line that the diff folds shows in the whole file.
      const folds = !('threadId' in scrollTarget);
      if (!element && folds && tries >= 5 && mode === 'diff') {
        setMode('file');
        return;
      }
      if (element || ++tries >= 120) setScrollTarget(null);
      else frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [scrollTarget, mode, queryClient, visible]);

  // A new grouping must not move the questions about the whole pull request, so they hang on
  // the first path of the pinned diff, not on the first file of a group.
  const firstPath = useMemo(
    () => view?.workspace.diff.map((diff) => diff.path).sort()[0] ?? null,
    [view?.workspace.diff],
  );
  const binary = useMemo(
    () => new Set(view?.workspace.diff.filter((diff) => diff.binary).map((diff) => diff.path)),
    [view?.workspace.diff],
  );
  const openable = useMemo(() => {
    const paths = new Set(view?.workspace.diff.map((diff) => diff.path));
    for (const change of view?.workspace.changes ?? [])
      for (const file of change.files) for (const test of file.tests) paths.add(test.testPath);
    // A binary file shows no lines to hold a thread.
    for (const path of binary) paths.delete(path);
    return paths;
  }, [view?.workspace, binary]);
  const isQuestion = (thread: Thread) => thread.path === firstPath && thread.toLine === null;
  const fileThreads = useMemo(
    () =>
      view
        ? codeThreads(view).filter((thread) => thread.path !== firstPath || thread.toLine !== null)
        : [],
    [view, firstPath],
  );
  /** A question about the whole pull request, or a thread on a file that shows no lines. */
  const isAboutAll = (thread: Thread) => isQuestion(thread) || !openable.has(thread.path);

  const byLine = useMemo(() => {
    const comments = new Map<string, ReviewComment[]>();
    const hosts = new Map<string, HostReviewThread[]>();
    if (!view) return { comments, hosts };
    for (const comment of lineComments(view)) {
      if (comment.toLine === null) continue;
      const key = lineKey(comment.path, comment.toLine);
      comments.set(key, [...(comments.get(key) ?? []), comment]);
    }
    for (const thread of view.hostThreads) {
      if (thread.line === null) continue;
      const key = lineKey(thread.path, thread.line);
      hosts.set(key, [...(hosts.get(key) ?? []), thread]);
    }
    return { comments, hosts };
  }, [view]);

  const part = useMemo(
    () => view && partOf(view, writing, showEarlier),
    [view, writing, showEarlier],
  );
  const partIds = useMemo(
    () =>
      new Set<string | number>(
        [...(part?.comments ?? []), ...(part?.hostThreads ?? [])].map(({ id }) => id),
      ),
    [part],
  );
  const counts = useMemo(() => {
    const files = new Map<string, FileCount>();
    if (part)
      for (const { concern, thread } of concernThreads(part)) {
        if (concern.group !== 'needs_you') continue;
        const count = files.get(thread.path) ?? noCount;
        files.set(thread.path, { ...count, concerns: count.concerns + 1 });
      }
    for (const comment of part?.comments ?? []) {
      if (comment.state !== 'proposed' && comment.state !== 'draft') continue;
      const count = { ...(files.get(comment.path) ?? noCount) };
      if (comment.state === 'draft') count.review += 1;
      else if (!comment.outdated) count.suggestions += 1;
      files.set(comment.path, count);
    }
    return files;
  }, [part]);
  const lineMarks = useMemo(
    () => (part ? marksByFile(part) : new Map<string, Map<number, CommentKind>>()),
    [part],
  );

  const state: ReviewState | null = useMemo(
    () =>
      view
        ? {
            view,
            editing,
            setEditing,
            agent,
            openThreads,
            texts,
          }
        : null,
    [view, editing, agent, openThreads, texts],
  );

  const look: ThreadLook | null = useMemo(
    () =>
      view
        ? {
            label: 'Private to you',
            kind: 'private',
            footer: (thread) => (
              <TurnIntoComment
                view={view}
                thread={thread}
                onDraft={(id) => {
                  setWriting(view.sessionId, true);
                  setEditing(id);
                }}
              />
            ),
          }
        : null,
    [view],
  );

  const head = view?.head ?? '';
  const base = view?.base ?? '';
  const fileSource = useMemo(
    () =>
      reviewFileSource({
        head,
        base,
        onOutdated: () => void queryClient.invalidateQueries({ queryKey: keys.review(sessionId) }),
      }),
    [head, base, queryClient, sessionId],
  );
  const createThread: CreateThread = useMemo(
    () => (params) =>
      atHead(queryClient, sessionId, () => request('threads.create', { ...params, head })),
    [head, queryClient, sessionId],
  );
  const setReviewed: SetReviewed = useMemo(
    () => (params) =>
      atHead(
        queryClient,
        sessionId,
        () => request('files.setReviewed', { ...params, head, base }),
        markOutdatedMessage,
      ),
    [head, base, queryClient, sessionId],
  );

  const changed =
    view && view.changedSinceReview !== null
      ? onlyChanged(view.workspace, view.changedSinceReview)
      : null;
  const shown = changedOnly && changed ? changed : view?.workspace;
  const shownPaths = shown ? pathsOf(shown) : [];
  // The filter or a new head can take the open file away.
  const path =
    selected !== null && shownPaths.includes(selected) ? selected : (shownPaths[0] ?? null);
  const remember = useNavigationDetail(
    visible
      ? {
          kind: 'review',
          path,
          changedOnly,
          mode,
          testPath,
          thread: focusedThread,
          overall: showsOverall,
        }
      : null,
    (saved) => {
      setSelected(saved.path);
      setChangedOnly(saved.changedOnly);
      setMode(saved.mode);
      setTestPath(saved.testPath);
      setFocusedThread(saved.thread);
      setEntry(saved.overall ? 'overall' : null);
      setScrollTarget(null);
    },
  );

  if (!view || !part || !state || !shown)
    return error ? <p className={changesStyles.empty}>{error.message}</p> : null;

  // Data from while the view was hidden can lack the file or the thread, so the request waits
  // for its refetch to settle. A failed refetch uses up the request.
  if (focus && handledFocus !== focus.nonce && (!isStale || error) && !isFetching) {
    setHandledFocus(focus.nonce);
    const root = view.workspace.root;
    const thread = focus.path ? null : findFocusedThread(codeThreads(view), focus);
    const target = focus.path
      ? focus.path.startsWith(`${root}/`)
        ? focus.path.slice(root.length + 1)
        : focus.path.replace(/^\.\//, '')
      : thread?.path;
    const inChanges = (path: string) =>
      view.workspace.changes.some((change) => change.files.some((file) => file.path === path));
    const owner = view.workspace.changes
      .flatMap((change) => change.files)
      .find((file) => file.tests.some((test) => test.testPath === target));
    if (target && inChanges(target)) {
      setSelected(target);
      setTestPath(null);
    } else if (target && owner) {
      setSelected(owner.path);
      setTestPath(target);
    }
    setChangedOnly(false);
    setEntry(null);
    setFocusedThread(thread?.id ?? null);
    const here = view.hostThreads.filter(
      ({ path, line }) => path === target && line !== null && line === focus.line,
    );
    if (here.length > 0) setOpenThreads(new Set(here.map(({ id }) => id)));
    setScrollTarget(
      thread ? { threadId: thread.id } : focus.line !== undefined ? { line: focus.line } : null,
    );
  }

  const allFiles = view.workspace.changes.flatMap((change) =>
    change.files.map((file) => ({ change, file })),
  );
  const located = allFiles.find((entry) => entry.file.path === path) ?? null;
  // The filter, a new grouping or a new head can move the open file away from the open test.
  const testLink = located?.file.tests.find((test) => test.testPath === testPath) ?? null;
  if (testPath !== null && !testLink) setTestPath(null);
  const marks = located ? lineMarks.get(located.file.path) : undefined;
  const testMarks = testLink ? lineMarks.get(testLink.testPath) : undefined;
  const threadsOf = (filePath: string) => {
    const list = codeThreads(view).filter(
      (thread) => thread.path === filePath && !isAboutAll(thread),
    );
    return list.length > 0 ? list : noThreads;
  };
  const aboutAll = codeThreads(view).filter(isAboutAll);
  // A thread on a binary file shows in the list of comments on code that changed.
  const openBinary = view.workspace.diff.some((diff) => diff.path === path && diff.binary);
  const lineless = view.hostThreads.filter(
    (thread) => thread.line === null && thread.path === path && !openBinary,
  );

  const selectFile = (next: string) => {
    if (next !== path || testPath || showsOverall) remember?.();
    setSelected(next);
    setTestPath(null);
    setFocusedThread(null);
    setEntry(null);
  };
  const openFileOf = ({ path: target }: { path: string }) => {
    if (!allFiles.some(({ file }) => file.path === target)) return;
    selectFile(target);
    if (!shownPaths.includes(target)) setChangedOnly(false);
  };

  const openEntry = (next: DraftEntry | undefined) => {
    setEntryReveal((count) => count + 1);
    if (next === 'overall') {
      if (!showsOverall) remember?.();
      setEntry(next);
      return;
    }
    const comment = view.comments.find(({ id }) => id === next);
    if (!comment) return;
    const thread = view.hostThreads.find(({ id }) => id === comment.replyTo);
    openFileOf(thread ?? comment);
    if (thread) setOpenThreads(new Set([thread.id]));
    setEntry(comment.id);
    setScrollTarget({ comment: comment.id });
  };

  const openHostThread = (thread: HostReviewThread) => {
    openFileOf(thread);
    setOpenThreads(new Set([thread.id]));
    setScrollTarget({ hostThread: thread.id });
  };

  const openNext = () => {
    const inFilter = nextInFolder(shown);
    const next = inFilter ?? nextInFolder(view.workspace);
    if (!next) return;
    selectFile(next.path);
    if (!inFilter) setChangedOnly(false);
    setReveal((count) => count + 1);
  };

  const renderLineExtras = (filePath: string, line: number): ReactNode => {
    const comments = byLine.comments.get(lineKey(filePath, line));
    const hosts = byLine.hosts.get(lineKey(filePath, line));
    if (!comments && !hosts) return null;
    // A block that does not show stays mounted, so that it keeps a text that is not saved.
    return (
      <div className={styles.extras}>
        {hosts?.map((thread) => (
          <div key={thread.id} hidden={!partIds.has(thread.id)}>
            <HostThreadBlock thread={thread} />
          </div>
        ))}
        {comments?.map((comment) => (
          <div key={comment.id} hidden={!partIds.has(comment.id)}>
            <CommentBlock comment={comment} />
          </div>
        ))}
      </div>
    );
  };

  return (
    <ReviewContext value={state}>
      <ViewerContext value={sessionId}>
        <ThreadLookContext value={look}>
          <FileSourceContext value={fileSource}>
            <CreateThreadContext value={createThread}>
              <SetReviewedContext value={setReviewed}>
                <div ref={page} className={styles.review} data-tour="review-changes">
                  <div>
                    <ReviewHeader view={view} />
                    <ChangeTotals workspace={view.workspace} place="page" onOpen={openNext} />
                  </div>
                  <div
                    className={styles.body}
                    data-tour="review-body"
                    style={{ gridTemplateColumns: `${fileListWidth}px auto minmax(0, 1fr)` }}
                  >
                    <div className={styles.side} data-part-column>
                      {writing ? (
                        <NewReviewList
                          current={entry}
                          reveal={entryReveal}
                          onOpen={openEntry}
                          onClose={canFollow(view) ? () => setWriting(sessionId, false) : undefined}
                          onDiscarded={() => {
                            setWriting(sessionId, null);
                            setEntry(null);
                            setOverallUsed(false);
                            closeLineForm.current?.();
                          }}
                          showEarlier={showEarlier}
                          onShowEarlier={setShowEarlier}
                        />
                      ) : (
                        <>
                          <Advice view={view} onWrite={() => setWriting(sessionId, true)} />
                          <NeedsYou
                            view={view}
                            onOpen={openHostThread}
                            onOpenPoint={(id) => onOpenReviews?.({ kind: 'concerns', ids: [id] })}
                          />
                        </>
                      )}
                      {changed !== null && (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-part
                          aria-pressed={changedOnly}
                          onClick={() => setChangedOnly(!changedOnly)}
                        >
                          Changed since your review ({new Set(pathsOf(changed)).size})
                        </Button>
                      )}
                      {changed === null && view.reviewedHead !== null && (
                        <p className={changesStyles.muted}>
                          The commit of your last review is gone from GitHub, so every file shows as
                          not reviewed.
                        </p>
                      )}
                      <FileNav
                        workspaces={[shown]}
                        reveal={reveal}
                        threads={fileThreads}
                        selected={path && !showsOverall ? { root: shown.root, path } : null}
                        onSelect={(file: FileRef) => selectFile(file.path)}
                        fileBadge={(file) => {
                          const count = counts.get(file.path);
                          return count ? <FileCounts {...count} /> : null;
                        }}
                        threadBadge={conversations}
                      />
                    </div>
                    <WidthResizer
                      label="File list width"
                      width={fileListWidth}
                      bounds={FILE_LIST_WIDTH}
                      onWidth={setFileListWidth}
                    />
                    <div
                      ref={mainScroller}
                      className={changesStyles.main}
                      hidden={showsOverall}
                      data-tour="review-file"
                      tabIndex={-1}
                      data-main-scroller={showsOverall ? undefined : true}
                      data-part-column
                      data-part
                      data-part-self
                    >
                      {located && (
                        <div className={styles.described} hidden={testLink !== null}>
                          <FileDescription
                            key={`${located.file.path}@${view.head}`}
                            workspace={view.workspace}
                            change={located.change}
                            file={located.file}
                          />
                          {lineless.length > 0 && (
                            <div
                              className={styles.lineless}
                              hidden={!lineless.some(({ id }) => partIds.has(id))}
                            >
                              <p className={changesStyles.muted}>
                                Threads on GitHub without a line in this version of the file.
                              </p>
                              {lineless.map((thread) => (
                                <div key={thread.id} hidden={!partIds.has(thread.id)}>
                                  <HostThreadBlock thread={thread} />
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      {located && testLink ? (
                        <TestFileView
                          key={`${testLink.testPath}@${view.head}`}
                          workspace={view.workspace}
                          testPath={testLink.testPath}
                          notes={testLink.notes}
                          threads={threadsOf(testLink.testPath)}
                          backLabel={basename(located.file.path)}
                          onBack={() => setTestPath(null)}
                          focusedThread={focusedThread}
                          visible={showsFile}
                          targetLine={
                            scrollTarget && 'line' in scrollTarget ? scrollTarget.line : undefined
                          }
                          {...(testMarks ? { lineMarks: testMarks } : {})}
                        />
                      ) : located ? (
                        <FileView
                          // Lines picked at an older head name other code at the new one.
                          key={`${located.file.path}@${view.head}`}
                          workspace={view.workspace}
                          change={located.change}
                          file={located.file}
                          threads={threadsOf(located.file.path)}
                          mode={mode}
                          onModeChange={setMode}
                          focusedThread={focusedThread}
                          onOpenTest={(path) => {
                            remember?.();
                            if (!allFiles.some((entry) => entry.file.path === path))
                              setTestPath(path);
                            else {
                              setSelected(path);
                              if (!shownPaths.includes(path)) setChangedOnly(false);
                            }
                          }}
                          visible={showsFile}
                          targetLine={
                            scrollTarget && 'line' in scrollTarget ? scrollTarget.line : undefined
                          }
                          withoutDescription
                          renderLineExtras={renderLineExtras}
                          {...(marks ? { lineMarks: marks } : {})}
                          renderLineForm={(filePath, range, close) => (
                            <LineForm
                              view={view}
                              path={filePath}
                              range={range}
                              writing={writing}
                              close={close}
                              onPublic={holdLineForm}
                            />
                          )}
                        />
                      ) : (
                        <p className={changesStyles.empty}>
                          The pull request has no changes to show.
                        </p>
                      )}
                      <ChangedCodeComments
                        openPath={located?.file.path ?? null}
                        part={part}
                        visible={showsFile}
                      />
                      {(firstPath !== null || aboutAll.length > 0) && (
                        <section
                          className={styles.aboutAll}
                          aria-label="Questions about the pull request"
                        >
                          {aboutAll.map((thread) => (
                            <div key={thread.id}>
                              {!isQuestion(thread) && !openable.has(thread.path) && (
                                <p className={changesStyles.muted}>
                                  <code>{thread.path}</code>,{' '}
                                  {binary.has(thread.path)
                                    ? 'now a binary file'
                                    : 'no longer in the pull request'}
                                </p>
                              )}
                              <ThreadBlock thread={thread} focused={thread.id === focusedThread} />
                            </div>
                          ))}
                          {firstPath !== null && (
                            // A part of its own, so Shift and an arrow pass it without entering
                            // its text box.
                            <div
                              data-part
                              data-part-self
                              tabIndex={-1}
                              role="group"
                              aria-label="Ask about the whole pull request"
                            >
                              <Composer
                                placeholder="Ask the review session about the whole pull request"
                                onSend={(body) =>
                                  request('threads.create', {
                                    sessionId,
                                    root: view.workspace.root,
                                    path: firstPath,
                                    fromLine: null,
                                    toLine: null,
                                    body,
                                  })
                                }
                              />
                            </div>
                          )}
                        </section>
                      )}
                    </div>
                    {overallUsed && (
                      <div
                        className={changesStyles.main}
                        hidden={!showsOverall}
                        tabIndex={-1}
                        data-main-scroller={showsOverall ? true : undefined}
                        data-part-column
                        data-part
                        data-part-self
                      >
                        <OverallPage />
                      </div>
                    )}
                  </div>
                  <SubmitBar
                    view={view}
                    agent={agent}
                    writing={writing}
                    onWrite={() => setWriting(sessionId, true)}
                    onNext={() => openEntry(nextToDecide(view, entry))}
                    onSent={() => {
                      // The review that went out gives Changes something to follow.
                      setWriting(sessionId, null);
                      setEntry(null);
                    }}
                    onOpenConcerns={() => onOpenReviews?.({ kind: 'concerns' })}
                  />
                </div>
              </SetReviewedContext>
            </CreateThreadContext>
          </FileSourceContext>
        </ThreadLookContext>
      </ViewerContext>
    </ReviewContext>
  );
}
