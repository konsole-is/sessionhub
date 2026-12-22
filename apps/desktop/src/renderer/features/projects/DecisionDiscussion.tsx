import { useEffect, useRef, useState } from 'react';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import ui from './ProjectDiscussion.module.css';
import styles from './DecisionDiscussion.module.css';

export type Verdict = 'Accepted' | 'Rejected';
type Message = { from: string; text: string; time: string; verdict?: Verdict };
type Thread = {
  messages: Message[];
  draft: string;
  resolved: boolean;
  pending: string;
};

const upgrade = {
  question: '@Sam Would existing clusters switch to manual updates?',
  teammate:
    'Clusters with a stored policy keep it. I’m less sure about older clusters where that field was never set.',
  ask: '@agent Would the controller change affect older clusters with no stored policy?',
  answer:
    'Yes. Reconciliation treats a missing policy as Manual, even for an older cluster. The compatibility rule only protects stored values.',
  followUp: '@agent What’s the smallest change that would protect those clusters?',
  next: 'Keep the old Rolling fallback for missing values in the controller. Set Manual on new resources at admission. Add an upgrade test for a legacy cluster with no stored policy.',
};

const incremental = {
  question: '@Sam What happens if an export lands exactly on the cutoff?',
  teammate: 'If two exports include the same boundary, readers may see the same event twice.',
  ask: '@agent How should readers handle the cutoff?',
  answer:
    'Include the cutoff so an event at the boundary cannot disappear. Readers can use stable event IDs to remove duplicates.',
  followUp: '@agent Which test would confirm that?',
  next: 'Export two adjacent intervals with one event exactly on the boundary. Merge the files by event ID and check the event appears once.',
};

export const exampleConversation: Message[] = [
  { from: 'You', text: upgrade.question, time: '10:32' },
  { from: 'Sam', text: upgrade.teammate, time: '10:34' },
  { from: 'You', text: upgrade.ask, time: '10:35' },
  { from: 'Your agent', text: upgrade.answer, time: '10:36' },
];

function mentions(text: string, name: string) {
  return text
    .split('\n')
    .some(
      (line) =>
        !line.trimStart().startsWith('>') &&
        new RegExp('(^|\\s)@' + name + '(?=$|[\\s,.!?:])', 'i').test(line),
    );
}

export function useDiscussions() {
  const [threads, update] = useState<Record<string, Thread>>({});
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const active = timers.current;
    return () => {
      for (const t of active) clearTimeout(t);
    };
  }, []);
  function reset() {
    for (const t of timers.current) clearTimeout(t);
    timers.current.clear();
    update({});
  }
  function forDecision(
    id: string,
    initial: Message[] = [],
    example: 'operator' | 'export' | 'general' = 'operator',
    askAgent = false,
  ) {
    const thread = threads[id] ?? {
      messages: initial,
      draft: askAgent ? incremental.ask : '',
      pending: '',
      resolved: false,
    };
    const followUp = thread.messages.some((msg) => msg.from === 'Your agent');
    const script = example === 'operator' ? upgrade : example === 'export' ? incremental : null;
    const sam = script?.question ?? '@Sam What trade-off should we review?';
    const ask = script
      ? followUp
        ? script.followUp
        : script.ask
      : '@agent What should we verify before accepting?';
    function change(patch: Partial<Thread>) {
      update((all) => ({ ...all, [id]: { ...(all[id] ?? thread), ...patch } }));
    }
    function send() {
      const text = thread.draft.trim();
      if (!text || thread.pending) return;
      const messages = [...thread.messages, { from: 'You', text, time: 'Now' }];
      const replies: Message[] = [];
      if (mentions(text, 'Sam'))
        replies.push({
          from: 'Sam',
          time: 'Now',
          text:
            script?.teammate ??
            'I’d check whether the other sessions have already started work on the affected steps.',
        });
      if (mentions(text, 'agent'))
        replies.push({
          from: 'Your agent',
          time: 'Now',
          text: script
            ? followUp
              ? script.next
              : script.answer
            : 'Compare the proposal with the current plan and check each dependent step before approving.',
        });
      const pending = replies.some((m) => m.from === 'Your agent')
        ? 'Your agent is replying…'
        : replies.length
          ? 'Sam is typing…'
          : '';
      change({ messages, draft: '', pending, resolved: false });
      if (!pending) return;
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        change({ messages: [...messages, ...replies], pending: '' });
      }, 1450);
      timers.current.add(timer);
    }
    function mention(who: 'Sam' | 'agent') {
      const sample = who === 'Sam' ? sam : ask;
      const { draft } = thread;
      change({
        resolved: false,
        draft:
          !draft.trim() || draft === sam || draft === ask
            ? sample
            : mentions(draft, who)
              ? draft
              : '@' + who + ' ' + draft,
      });
    }
    const count = thread.messages.filter((message) => message.text).length;
    return { ...thread, count, change, send, mention };
  }
  return { forDecision, reset };
}

export type DiscussionState = ReturnType<ReturnType<typeof useDiscussions>['forDecision']>;

export function DecisionDiscussion({
  thread,
  readOnly = false,
  onDecide,
  outcome,
}: {
  thread: DiscussionState;
  readOnly?: boolean;
  onDecide?: (verdict: Verdict) => void;
  outcome?: string;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const { messages, pending, draft, change, resolved } = thread;
  const sent = useRef(false);
  const canDecide = !readOnly && !!onDecide;
  const hasText = draft.trim().length > 0;
  function decide(verdict: Verdict) {
    if (!onDecide || readOnly || pending) return;
    sent.current = true;
    change({
      draft: '',
      messages: [...messages, { from: 'You', text: draft.trim(), verdict, time: 'Now' }],
    });
    onDecide(verdict);
  }
  useEffect(() => {
    if (sent.current) end.current?.scrollIntoView({ block: 'nearest' });
  }, [messages.length, pending]);
  function mention(who: 'Sam' | 'agent') {
    thread.mention(who);
    input.current?.focus();
  }
  return (
    <section className={styles.thread} aria-label="Decision discussion">
      <div className={ui.between}>
        <div className={ui.line}>
          <Icon name="comment" size={15} />
          <strong>Shared with the project</strong>
          {resolved && <Badge tone="done">Resolved</Badge>}
        </div>
        {!readOnly && messages.length > 0 && (
          <button
            className={ui.link}
            disabled={!!pending}
            onClick={() => change({ resolved: !resolved })}
          >
            {resolved ? 'Reopen thread' : 'Resolve thread'}
          </button>
        )}
      </div>
      <div role="log" aria-label="Shared comments">
        {messages.map((m, i) => (
          <div
            className={styles.entry}
            key={i}
            tabIndex={-1}
            data-comment={i}
            data-verdict={m.verdict}
          >
            <span className={styles.avatar} data-who={m.from} aria-hidden>
              {m.from === 'Your agent' ? '✦' : m.from[0]}
            </span>
            <div>
              <div className={ui.line + ' ' + styles.byline}>
                <strong>{m.from}</strong>
                {m.verdict && (
                  <Badge tone={m.verdict === 'Accepted' ? 'done' : 'danger'}>{m.verdict}</Badge>
                )}
                <time>{m.time}</time>
              </div>
              {m.text && (
                <p>
                  {m.text.split(/(@(?:Sam|agent)\b)/i).map((part, k) =>
                    k % 2 ? (
                      <span className={styles.tag} key={k}>
                        {part}
                      </span>
                    ) : (
                      part
                    ),
                  )}
                </p>
              )}
              {m.verdict && outcome && <small>{outcome}</small>}
            </div>
          </div>
        ))}
      </div>
      <div role="status" className={styles.status}>
        {pending}
      </div>
      {(!resolved || canDecide) && !readOnly && (
        <form
          aria-label="Review decision"
          className={styles.composer}
          onSubmit={(event) => {
            event.preventDefault();
            sent.current = true;
            thread.send();
          }}
        >
          <textarea
            ref={input}
            data-composer
            rows={2}
            aria-label="Discussion comment"
            placeholder={
              canDecide
                ? 'Leave a comment, mention @Sam or ask @agent…'
                : 'Comment, mention @Sam or ask @agent…'
            }
            value={draft}
            onChange={(event) => change({ draft: event.target.value })}
          />
          <div className={styles.controls}>
            <div className={styles.mentions}>
              <button type="button" className={ui.link} onClick={() => mention('Sam')}>
                @Sam
              </button>
              <button type="button" className={ui.link} onClick={() => mention('agent')}>
                @agent
              </button>
            </div>
            <div className={styles.buttons}>
              <Button
                type="submit"
                size="sm"
                variant={canDecide ? 'default' : 'primary'}
                disabled={!hasText || !!pending}
              >
                Comment
              </Button>
              {canDecide && (
                <>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={!!pending}
                    onClick={() => decide('Rejected')}
                  >
                    {hasText ? 'Reject with comment' : 'Reject'}
                  </Button>
                  <Button
                    size="sm"
                    className={styles.accept}
                    disabled={!!pending}
                    onClick={() => decide('Accepted')}
                  >
                    {hasText ? 'Accept with comment' : 'Accept'}
                  </Button>
                </>
              )}
            </div>
          </div>
        </form>
      )}
      <div ref={end} className={styles.hint}>
        {!readOnly &&
          (resolved
            ? 'Commenting reopens this thread.'
            : 'Simulated replies · Select a mention to try a sample question.')}
      </div>
    </section>
  );
}
