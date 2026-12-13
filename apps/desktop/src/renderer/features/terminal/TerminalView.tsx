import type { Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useConfig, useTerminals } from '../../api/queries.ts';
import { Button, IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { TerminalPane } from './TerminalPane.tsx';
import styles from './Terminal.module.css';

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
          onClick={() => void request('sessions.takeOver', { sessionId: session.id })}
        >
          Take over
        </Button>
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
          <TerminalPane key={agent.id} terminalId={agent.id} autoFocus {...settings} />
        ) : (
          <div className={styles.notice}>
            <p>
              {session.needsReopen
                ? 'The computer restarted since this session last ran.'
                : 'The agent is not running.'}
            </p>
            <Button
              variant="primary"
              onClick={() => void request('sessions.reopen', { sessionId: session.id })}
            >
              Reopen
            </Button>
          </div>
        )}
      </section>
      {shells.length > 0 && (
        <div className={styles.shells}>
          {shells.map((shell) => (
            <section key={shell.id} className={styles.column} aria-label="Shell">
              <header className={styles.bar}>
                <span>shell</span>
                <IconButton
                  label="Close shell"
                  onClick={() => void request('terminals.close', { terminalId: shell.id })}
                >
                  <Icon name="close" size={14} />
                </IconButton>
              </header>
              <TerminalPane terminalId={shell.id} autoFocus {...settings} />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
