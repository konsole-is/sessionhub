import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import {
  isAutoFixNote,
  type HostItem,
  type HostItemLink,
  type Thread,
  type WaitingEntry,
} from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { afterDialogs } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { when } from '../../components/format.ts';
import { Icon } from '../../components/Icon.tsx';
import { useArrowList } from '../../keys/useArrowList.ts';
import { Markdown } from '../overview/Markdown.tsx';
import { AutoFixNote, SessionChat, askedThread } from './SessionChat.tsx';
import { Conversation } from './Conversation.tsx';
import { CountBadge } from './CountBadge.tsx';
import { conversationEntryId, type GitTarget } from './target.ts';
import { conversation, type ConversationFilter } from './conversation.ts';
import {
  actionRows,
  banner,
  fixedConflict,
  itemState,
  itemTabLabels,
  itemTabs,
  stateLabels,
  step,
  type ActionRow,
  type ItemTab,
} from './git.ts';
import styles from './Git.module.css';

/** One pull request or issue: a banner, its header, and its tabs. */
export function GitItem({
  agent,
  item,
  items,
  onOpenItem,
  onOpenInChanges,
  sessionId,
  source = null,
  onShowSession,
  threads,
  target,
  stateDetails,
  initialEntryId,
  chosen,
  conversationFilter,
  onTab,
  onFilter,
}: {
  stateDetails?: ReactNode;
  agent: string | undefined;
  initialEntryId: string | null;
  chosen: ItemTab;
  conversationFilter: ConversationFilter;
  onTab: (tab: ItemTab, filter?: ConversationFilter) => void;
  onFilter: (filter: ConversationFilter) => void;
  item: HostItem;
  /** The session that the item comes from, when it is not the session of the tab. */
  source?: { id: string; title: string } | null;
  /** Opens the session that the item comes from. */
  onShowSession?: (sessionId: string) => void;
  /** An entry of this item to open, such as the entry of a clicked notification. */
  target?: GitTarget | null;
  /** The session whose Git tab this is. */
  sessionId: string;
  /** The threads that carry the owner's questions and fix requests, from the Git view. */
  threads: Thread[];
  /** Every item of the list, so that a linked one opens in the tab. */
  items: HostItem[];
  onOpenItem: (key: string) => void;
  onOpenInChanges?: (prUrl: string, hostThreadId: string) => void;
}) {
  const prefix = useId();
  const [showDetails, setShowDetails] = useState(false);
  const tabs = itemTabs(item);
  const tab = tabs.includes(chosen) ? chosen : 'summary';
  const targetEntry = target?.entry;
  const missing =
    targetEntry &&
    (targetEntry.kind === 'conflict'
      ? chosen === 'conflicts' && !tabs.includes('conflicts')
      : chosen === 'conversation' &&
        !conversation(item).some(
          (e) =>
            e.id === conversationEntryId(targetEntry) &&
            (e.kind !== 'thread' || e.thread.comments.some((c) => c.id === targetEntry.id)),
        ));
  const root = useRef<HTMLElement>(null);
  const unavailable = useRef<HTMLParagraphElement>(null);
  const handled = useRef<GitTarget | null>(null);
  useEffect(() => {
    const shown = target?.entry;
    if (!shown || handled.current === target) return;
    return afterDialogs(() => {
      handled.current = target;
      if (missing) {
        unavailable.current?.focus();
        return;
      }
      if (tab !== (shown.kind === 'conflict' ? 'conflicts' : 'conversation')) return;
      const id = conversationEntryId(shown);
      const entry = [...(root.current?.querySelectorAll<HTMLElement>('[data-entry]') ?? [])].find(
        (element) => element.dataset.entry === id,
      );
      if (!entry) return;
      const destination =
        shown.kind === 'thread'
          ? [...entry.querySelectorAll<HTMLElement>('[data-reply]')].find(
              (reply) => reply.dataset.reply === shown.id,
            )
          : entry;
      if (!destination) return;
      destination.scrollIntoView?.({ block: 'center' });
      destination.focus();
      target.onOpened?.();
    });
  }, [target, tab, missing]);
  const notice = banner(item);
  const state = itemState(item);
  const splitMeta = !!stateDetails || !!(source && item.pullRequest);
  const links = item.pullRequest?.issues ?? [];

  /** Opens a linked item in the tab when the list has it, else, or with Shift, in the browser. */
  const openLink = (event: MouseEvent, link: HostItemLink) => {
    event.preventDefault();
    const listed = items.find((other) => other.url === link.url);
    if (listed && !event.shiftKey) onOpenItem(listed.key);
    else void bridge().openUrl(link.url);
  };
  const onTabKey = (event: KeyboardEvent, index: number) => {
    const next = step(event, index, tabs.length, 'ArrowLeft', 'ArrowRight');
    if (next === null) return;
    event.preventDefault();
    onTab(tabs[next]!);
    document.getElementById(`${prefix}-${tabs[next]}`)?.focus();
  };

  return (
    <article ref={root} className={styles.item}>
      {missing && (
        <p ref={unavailable} tabIndex={-1} role="status" className={styles.banner}>
          This entry is no longer available.
        </p>
      )}
      {notice && (
        <p className={styles.banner} data-tone={notice.tone} role="status">
          {notice.text}
        </p>
      )}
      <header className={styles.header} data-part>
        <h2>
          <a
            href={item.url}
            onClick={(event) => {
              event.preventDefault();
              void bridge().openUrl(item.url);
            }}
          >
            {item.title || item.url}
          </a>{' '}
          <span className={styles.muted}>#{item.number}</span>
        </h2>
        <p className={styles.meta}>
          {!stateDetails && (
            <span className={styles.state} data-state={state}>
              {stateLabels[state]}{' '}
            </span>
          )}
          {item.repo}
          {item.pullRequest &&
            ` · ${item.pullRequest.headRefName} into ${item.pullRequest.baseRefName}`}
          {item.linkedOnly && ' · linked from a pull request'}
          <span className={splitMeta ? styles.origin : undefined}>
            {source && (
              <>
                {splitMeta ? 'from session ' : ' · from session '}
                {onShowSession ? (
                  <button
                    type="button"
                    className={styles.sessionLink}
                    onClick={() => onShowSession(source.id)}
                  >
                    {source.title}
                  </button>
                ) : (
                  source.title
                )}
              </>
            )}
            {item.fetchedAt && (
              <>
                {source || !stateDetails ? ' ' : ''}
                <span className={styles.readTime}>
                  {source || !stateDetails ? '· read ' : 'Read '}
                  {when(item.fetchedAt)}
                </span>
              </>
            )}
          </span>
        </p>
        {stateDetails && (
          <>
            <button
              type="button"
              className={styles.state + ' ' + styles.stateToggle}
              data-state={state}
              aria-expanded={showDetails}
              aria-controls={prefix + '-state'}
              onClick={() => setShowDetails(!showDetails)}
            >
              {stateLabels[state]}
              <span>
                {showDetails ? 'Hide' : 'Show'} {state === 'draft' ? 'reason' : 'details'}
                <Icon name="chevron" size={11} />
              </span>
            </button>
            <div className={styles.stateDetails} id={prefix + '-state'} hidden={!showDetails}>
              {stateDetails}
            </div>
          </>
        )}
        {links.length > 0 && (
          <p className={styles.chips}>
            {links.map((link) => (
              <a
                key={link.url}
                href={link.url}
                className={styles.chip}
                title={`${link.closes ? 'Closes' : 'Mentions'} this issue. Shift and a click open it in the browser.`}
                onClick={(event) => openLink(event, link)}
              >
                {link.closes ? 'Closes' : 'Mentions'} #{link.number}
                {link.title && ` ${link.title}`}
              </a>
            ))}
          </p>
        )}
        <ErrorText error={item.error} />
      </header>
      <div className={styles.itemTabs} role="tablist" aria-label="Item views" data-part>
        {tabs.map((id, index) => (
          <button
            key={id}
            id={`${prefix}-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={`${prefix}-panel`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => onTab(id)}
            onKeyDown={(event) => onTabKey(event, index)}
          >
            {itemTabLabels[id]}
          </button>
        ))}
      </div>
      {/* The Conversation marks parts of its own, so the panel is a part only in other tabs. */}
      <section
        id={`${prefix}-panel`}
        role="tabpanel"
        data-entry={tab === 'conflicts' ? 'conflict' : undefined}
        tabIndex={tab === 'conflicts' ? -1 : undefined}
        aria-labelledby={`${prefix}-${tab}`}
        data-part
      >
        {tab === 'summary' && <Summary item={item} onTab={onTab} />}
        {tab === 'conversation' && (
          <Conversation
            initialEntryId={initialEntryId}
            agent={agent}
            target={target ?? null}
            item={item}
            filter={conversationFilter}
            sessionId={sessionId}
            threads={threads}
            onFilter={onFilter}
            {...(onOpenInChanges ? { onOpenInChanges } : {})}
          />
        )}
        {tab === 'conflicts' && <Conflicts item={item} sessionId={sessionId} threads={threads} />}
        {tab === 'commits' && <Commits item={item} />}
        {tab === 'checks' && <Checks item={item} />}
        {tab === 'pulls' && <PullRequests item={item} items={items} onOpenItem={onOpenItem} />}
      </section>
    </article>
  );
}

function Summary({
  item,
  onTab,
}: {
  item: HostItem;
  onTab: (tab: ItemTab, filter?: ConversationFilter) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useArrowList(list, { items: '[data-git-action]:not(:disabled)' });
  const run = (row: ActionRow) => {
    if (row.action?.kind === 'browser') void bridge().openUrl(row.action.url);
    else if (row.action?.kind === 'tab') onTab(row.action.tab, row.action.filter);
  };
  return (
    <>
      <ul ref={list} className={styles.actions}>
        {actionRows(item).map((row) => (
          <li key={row.id}>
            <button
              type="button"
              className={styles.action}
              data-git-action
              data-tone={row.tone}
              disabled={!row.action}
              onClick={() => run(row)}
            >
              <span className={styles.actionLabel}>{row.label}</span>
              <span className={styles.actionValue}>
                {row.count !== undefined && (row.tone === 'waiting' || row.tone === 'fixed') ? (
                  <CountBadge kind={row.tone} count={row.count} />
                ) : (
                  row.value
                )}
              </span>
              {row.hint && (
                <span className={styles.actionHint}>
                  {row.hint}
                  {row.action?.kind === 'browser' && <Icon name="external" size={12} />}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      <Description item={item} />
    </>
  );
}

/**
 * The description, rendered, with an editor. Save sends the text that the editor started
 * from, so a description that changed on the host in the meantime is not overwritten; the
 * editor then keeps the owner's text.
 */
export function Description({ item }: { item: HostItem }) {
  const body = item.pullRequest?.body ?? item.issue?.body ?? null;
  const [draft, setDraft] = useState<{ text: string; from: string } | null>(null);
  const save = useAction();
  if (body === null) return null;
  if (draft)
    return (
      <form
        className={styles.editor}
        onSubmit={(event) => {
          event.preventDefault();
          void save
            .run(() =>
              request('git.updateDescription', {
                key: item.key,
                body: draft.text,
                expectedBody: draft.from,
              }),
            )
            .then((saved) => saved && setDraft(null));
        }}
      >
        <label htmlFor={`${item.key}-description`}>Description</label>
        <textarea
          id={`${item.key}-description`}
          value={draft.text}
          rows={14}
          onChange={(event) => setDraft({ ...draft, text: event.target.value })}
        />
        <ErrorText error={save.error} />
        <div className={styles.editorButtons}>
          <Button type="submit" variant="primary" size="sm" disabled={save.busy}>
            Save
          </Button>
          <Button size="sm" disabled={save.busy} onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  return (
    <div className={styles.description}>
      {body.trim() ? <Markdown text={body} /> : <p className={styles.muted}>No description.</p>}
      <Button size="sm" onClick={() => setDraft({ text: body, from: body })}>
        Edit description
      </Button>
    </div>
  );
}

function Conflicts({
  item,
  sessionId,
  threads,
}: {
  item: HostItem;
  sessionId: string;
  threads: Thread[];
}) {
  const files = item.pullRequest?.conflictFiles;
  const entry = { kind: 'conflict' as const, id: 'conflict' };
  const isConflict = (other: WaitingEntry) => other.kind === 'conflict';
  const waiting = item.waiting.find(isConflict);
  const owed = waiting ? undefined : item.withAgent?.find(isConflict);
  const open = waiting ?? owed;
  const fixed = open ? undefined : fixedConflict(item);
  const accept = useAction();
  const thread = askedThread(threads, item, entry);
  return (
    <div className={styles.panel}>
      <AutoFixNote note={thread?.messages.findLast(isAutoFixNote)} />
      {fixed && (
        <div className={styles.conflictFix}>
          <span>Auto-fixed</span>
          <Button
            disabled={accept.busy}
            size="sm"
            variant="primary"
            onClick={() =>
              void accept.run(() =>
                request('git.reviewFix', { key: item.key, id: fixed.id, reopen: false }),
              )
            }
          >
            <Icon name="check" size={13} />
            Accept fix
          </Button>
          <ErrorText error={accept.error} />
        </div>
      )}
      {item.pullRequest?.mergeable === 'conflicting' && (
        <p>
          {item.pullRequest?.headRefName} conflicts with {item.pullRequest?.baseRefName}.{' '}
          {files
            ? 'These files have conflicts:'
            : `${item.hostName} does not say which files have conflicts. Merge ${item.pullRequest?.baseRefName} into the branch to see them.`}
        </p>
      )}
      {files && (
        <ul className={styles.files}>
          {files.map((file) => (
            <li key={file}>{file}</li>
          ))}
        </ul>
      )}
      <SessionChat
        item={item}
        sessionId={sessionId}
        entry={entry}
        thread={thread}
        discussion={open?.discussion ?? false}
        question={open?.question ?? null}
        withAgent={owed?.agent ?? null}
        waitingId={waiting?.id ?? null}
      />
    </div>
  );
}

function Commits({ item }: { item: HostItem }) {
  const list = useRef<HTMLUListElement>(null);
  useArrowList(list, { items: '[data-commit]' });
  const pr = item.pullRequest;
  if (!pr) return null;
  return (
    <div className={styles.panel}>
      {pr.commits.length === 0 ? (
        <p className={styles.muted}>No commits.</p>
      ) : (
        <ul ref={list} className={styles.commits}>
          {pr.commits.map((commit) => (
            <li key={commit.oid} data-commit>
              <span className={styles.oid}>{commit.oid.slice(0, 7)}</span>
              <span className={styles.commitMessage}>{commit.message}</span>
              <span className={styles.muted}>
                {commit.author} · {when(commit.committedAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {pr.commitCount > pr.commits.length && (
        <p className={styles.muted}>
          The newest {pr.commits.length} of {pr.commitCount} commits.
        </p>
      )}
    </div>
  );
}

const checkLabels = { passed: 'Passed', failed: 'Failed', running: 'Running' } as const;

function Checks({ item }: { item: HostItem }) {
  const list = useRef<HTMLUListElement>(null);
  useArrowList(list, { items: '[data-check]' });
  const checks = item.pullRequest?.checks ?? [];
  const order = { failed: 0, running: 1, passed: 2 };
  return (
    <div className={styles.panel}>
      {checks.length === 0 ? (
        <p className={styles.muted}>No checks.</p>
      ) : (
        <ul ref={list} className={styles.checks}>
          {[...checks]
            .sort((a, b) => order[a.state] - order[b.state])
            .map((check, index) => (
              <li key={`${check.name}-${index}`}>
                <span className={styles.checkState} data-state={check.state}>
                  {checkLabels[check.state]}
                </span>
                {check.url ? (
                  <a
                    href={check.url}
                    data-check
                    onClick={(event) => {
                      event.preventDefault();
                      void bridge().openUrl(check.url!);
                    }}
                  >
                    {check.name} <Icon name="external" size={12} />
                  </a>
                ) : (
                  <span data-check>{check.name}</span>
                )}
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}

function PullRequests({
  item,
  items,
  onOpenItem,
}: {
  item: HostItem;
  items: HostItem[];
  onOpenItem: (key: string) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useArrowList(list, { items: '[data-pull]' });
  const links = item.issue?.pullRequests ?? [];
  return (
    <div className={styles.panel}>
      {links.length === 0 ? (
        <p className={styles.muted}>No pull request closes or mentions this issue.</p>
      ) : (
        <ul ref={list} className={styles.links}>
          {links.map((link) => {
            const listed = items.find((other) => other.url === link.url);
            return (
              <li key={link.url}>
                <a
                  href={link.url}
                  data-pull
                  onClick={(event) => {
                    event.preventDefault();
                    if (listed && !event.shiftKey) onOpenItem(listed.key);
                    else void bridge().openUrl(link.url);
                  }}
                >
                  {link.repo}#{link.number}
                  {link.title && ` ${link.title}`}
                </a>{' '}
                <span className={styles.muted}>{link.closes ? 'closes it' : 'mentions it'}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
