import type { Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useConfig, useTerminals } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button, IconButton } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { TerminalPane } from './TerminalPane.tsx';
import styles from './Terminal.module.css';

function ShellHeader({ terminalId }: { terminalId: string }) {
  const close = useAction();
  return (
    <header className={styles.bar}>
      <span>shell</span>
      <ErrorText error={close.error} />
      <IconButton
        label="Close shell"
        data-close-shell
        aria-disabled={close.busy}
        onClick={() => void close.run(() => request('terminals.close', { terminalId }))}
      >
        <Icon name="close" size={14} />
      </IconButton>
    </header>
  );
}

/** The agent terminal of a session, with its shells beside it. */
export function TerminalView({
  session,
  connectionEpoch,
}: {
  session: Session;
  connectionEpoch: number;
}) {
  const terminals = useTerminals(session.id).data ?? [];
  const config = useConfig().data;
  const action = useAction();
  const agent = terminals.find((terminal) => terminal.kind === 'agent' && terminal.alive);
  const shells = terminals.filter((terminal) => terminal.kind === 'shell' && terminal.alive);
  const settings = {
    fontSize: config?.terminal.fontSize ?? 13,
    scrollback: config?.terminal.scrollback ?? 10000,
    rightClick: config?.terminal.rightClick ?? 'paste',
    connectionEpoch,
  };

  if (session.outside) {
    return (
      <div className={styles.notice}>
        <p>
          This session runs in a terminal outside sessionhub. Its overview and changes stay current
          from its hooks.
        </p>
        <p>
          To move it here, exit the agent in the other terminal first. Then take it over: sessionhub
          resumes the session in a terminal that it can type comments into.
        </p>
        <Button
          variant="primary"
          aria-disabled={action.busy}
          onClick={() =>
            void action.run(() => request('sessions.takeOver', { sessionId: session.id }))
          }
        >
          Take over
        </Button>
        <ErrorText error={action.error} />
      </div>
    );
  }

  return (
    <div className={styles.layout}>
      <section className={styles.column} aria-label="Agent terminal">
        <header className={styles.bar}>
          <span>{session.agent}</span>
          <span className={styles.cwd}>{session.cwd}</span>
        </header>
        {agent ? (
          <TerminalPane
            key={agent.id}
            terminalId={agent.id}
            zone={{ kind: 'agent' }}
            autoFocus
            {...settings}
          />
        ) : (
          <div className={styles.notice}>
            <p>
              {session.needsReopen
                ? 'The computer restarted since this session last ran.'
                : 'The agent is not running.'}
            </p>
            <Button
              variant="primary"
              aria-disabled={action.busy}
              onClick={() =>
                void action.run(() => request('sessions.reopen', { sessionId: session.id }))
              }
            >
              Reopen
            </Button>
            <ErrorText error={action.error} />
          </div>
        )}
      </section>
      {shells.length > 0 && (
        <div className={styles.shells}>
          {shells.map((shell, column) => (
            <section key={shell.id} className={styles.column} aria-label="Shell" data-shell>
              <ShellHeader terminalId={shell.id} />
              <TerminalPane
                terminalId={shell.id}
                zone={{ kind: 'shell', column }}
                autoFocus
                {...settings}
              />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
