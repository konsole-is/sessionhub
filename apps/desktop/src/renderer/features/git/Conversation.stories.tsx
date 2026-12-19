import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import styles from './ConversationPreview.module.css';

const fix =
  'Fixed in 01045c79. The check compares the current tree with the tracked PR head when that head is an ancestor. The regression with a stale local base accepts an empty commit and rejects a revert that restores the original base tree.';
const filters = ['All', 'Waits for me', 'Auto-fixed'] as const;
type Filter = (typeof filters)[number];

function ConversationPreview() {
  const [filter, setFilter] = useState<Filter>('All');
  const [status, setStatus] = useState<'Auto-fixed' | 'Waits for me' | 'Reviewed'>('Auto-fixed');
  const [resolved, setResolved] = useState(true);
  const [panel, setPanel] = useState('');
  const [reply, setReply] = useState('');
  const [chat, setChat] = useState('');
  const toggle = (name: string) => setPanel(panel === name ? '' : name);
  const auto = status === 'Auto-fixed';
  const visible = filter === 'All' || filter === status;
  const privateChat = panel === 'chat';

  return (
    <main className={styles.preview}>
      <nav aria-label="Show entries">
        {filters.map((name) => (
          <button
            key={name}
            aria-pressed={filter === name}
            onClick={() => {
              setFilter(name);
              setPanel('');
            }}
          >
            {name}
          </button>
        ))}
      </nav>
      {visible && (
        <article>
          <header>
            <button
              className={styles.path}
              onClick={() => toggle('changes')}
              aria-label="Open in Changes"
            >
              <code>
                packages/daemon/src/changes/<strong>changes-service.ts</strong> ↗
              </code>
            </button>
            <span className={styles.status}>{status}</span>
          </header>
          {panel === 'changes' && (
            <aside>Preview only · Opens the thread in Changes at commit 01045c79.</aside>
          )}
          <div className={styles.meta}>
            <Icon name="github" size={14} />
            {resolved ? 'Resolved' : 'Unresolved'} · Outdated
          </div>
          <section>
            <b>copilot-pull-request-reviewer</b> <small>Bot · 5:10 PM</small>
            <p>
              After a PR is squash-merged, a later revert restoring the original merge-base tree
              produces no files here, allowing Done even though the revert has not landed.
              Conversely, an empty commit after a merged PR can block Done when the local base is
              stale despite adding no work. Compare subsequent work against the tracked PR head and
              use that baseline for landing detection, with regressions for both cases.
            </p>
          </section>
          <section>
            <b>sourcehawk</b> <small>5:18 PM</small>
            <p>{fix}</p>
          </section>
          {reply && (
            <section>
              <b>You</b> <small>Public reply · Preview</small>
              <p>{reply}</p>
            </section>
          )}
          <footer>
            {auto && (
              <>
                <Button
                  variant="primary"
                  onClick={() => {
                    setStatus('Reviewed');
                    setPanel('');
                  }}
                >
                  Looks right
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => toggle('reopen')}
                  aria-expanded={panel === 'reopen'}
                >
                  Reopen…
                </Button>
              </>
            )}
            <span className={styles.spacer} />
            <Button variant="ghost" onClick={() => toggle('chat')} aria-expanded={privateChat}>
              Codex · {chat ? 2 : 1}
            </Button>
            <Button
              variant="ghost"
              onClick={() => toggle('github')}
              aria-expanded={panel === 'github'}
            >
              <Icon name="github" size={14} /> GitHub ▾
            </Button>
          </footer>
          {panel === 'reopen' && (
            <aside>
              <p>
                {resolved
                  ? 'Reopen this thread on GitHub and move it to Waits for me?'
                  : 'Move this open thread from Auto-fixed to Waits for me?'}
              </p>
              <Button
                onClick={() => {
                  setResolved(false);
                  setStatus('Waits for me');
                  setPanel('');
                }}
              >
                {resolved ? 'Reopen and move' : 'Move to Waits for me'}
              </Button>
              <Button variant="ghost" onClick={() => setPanel('')}>
                Cancel
              </Button>
            </aside>
          )}
          {panel === 'github' && (
            <aside>
              <Button onClick={() => toggle('reply')}>Reply publicly…</Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setResolved(!resolved);
                  setPanel('');
                }}
              >
                {resolved ? 'Unresolve' : 'Resolve'} on GitHub only
              </Button>
              <p>
                Everyone on the pull request can see this.{' '}
                {auto && 'Changing the GitHub status keeps this fix in Auto-fixed.'}
              </p>
            </aside>
          )}
          {(privateChat || panel === 'reply') && (
            <aside>
              {privateChat && (
                <>
                  <b>Private chat with Codex</b> · Nothing to answer
                  <p>Auto-fix sent this to Codex · 5:11 PM</p>
                  <p>Codex · {fix}</p>
                  {chat && <p>You · {chat}</p>}
                </>
              )}
              <form
                key={panel}
                onSubmit={(event) => {
                  event.preventDefault();
                  const text = String(new FormData(event.currentTarget).get('message')).trim();
                  if (!text) return;
                  if (privateChat) setChat(text);
                  else {
                    setReply(text);
                    setPanel('');
                  }
                  event.currentTarget.reset();
                }}
              >
                <label>
                  {privateChat
                    ? 'Message Codex privately'
                    : 'Public reply visible to everyone on the pull request'}
                  <textarea name="message" required />
                </label>
                <Button type="submit">
                  {privateChat ? 'Send privately' : 'Reply on GitHub'} · Preview
                </Button>
                <Button variant="ghost" onClick={() => setPanel('')}>
                  Close
                </Button>
              </form>
            </aside>
          )}
        </article>
      )}
      {filter !== 'Auto-fixed' && (
        <article>
          <header>
            <code>
              src/<strong>session-queue.ts</strong> · 40–44
            </code>
            <span className={styles.status}>Waits for me</span>
          </header>
          <section>
            <b>copilot-pull-request-reviewer</b> <small>Bot · 4:32 PM</small>
            <p>Recheck stop eligibility inside the session queue.</p>
          </section>
        </article>
      )}
      {!visible && filter === 'Auto-fixed' && <p>No more auto-fixes to review.</p>}
      {(status !== 'Auto-fixed' || !resolved) && (
        <div role="status">
          {status} · {resolved ? 'Resolved' : 'Unresolved'} on GitHub{' '}
          <Button
            variant="ghost"
            onClick={() => {
              setStatus('Auto-fixed');
              setResolved(true);
              setPanel('');
            }}
          >
            Undo
          </Button>
        </div>
      )}
    </main>
  );
}

const meta = { title: 'Git/Conversation', component: ConversationPreview } satisfies Meta<
  typeof ConversationPreview
>;
export default meta;
export const FlatList: StoryObj<typeof meta> = {};
