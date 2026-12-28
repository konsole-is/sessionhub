import { useId, useState } from 'react';
import { startsMoreThanAgent, type AgentConfig } from '@sessionhub/protocol';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { TextSetting } from './fields.tsx';
import { DefaultModel } from './DefaultModel.tsx';
import type { SectionProps } from './SettingsView.tsx';
import styles from './Settings.module.css';

/**
 * The agents that sessionhub starts, each on one line that opens its commands, and a form that
 * adds one. A new agent opens at once.
 */
export function Providers({ config, save, errors }: SectionProps) {
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const names = Object.keys(config.agents);
  const toggle = (agent: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(agent)) next.add(agent);
      return next;
    });
  const setAgent = (agent: string, field: string, change: (agent: AgentConfig) => AgentConfig) =>
    save(`agents.${agent}.${field}`, (current) => {
      const existing = current.agents[agent];
      if (!existing) return current;
      return { ...current, agents: { ...current.agents, [agent]: change(existing) } };
    });
  const removeAgent = (agent: string) =>
    save('agents', (current) => {
      const agents = { ...current.agents };
      delete agents[agent];
      return { ...current, agents };
    });
  const addAgent = () => {
    const agent = name.trim();
    if (!agent) return;
    if (names.includes(agent)) {
      setNameError(`An agent called ${agent} exists already.`);
      return;
    }
    setNameError(null);
    void save('agents', (current) => ({
      ...current,
      agents: { ...current.agents, [agent]: { command: agent, resume: null } },
    })).then((outcome) => {
      if (outcome !== 'saved') return;
      setName('');
      setOpen((current) => new Set(current).add(agent));
    });
  };
  return (
    <>
      <div className={styles.card}>
        {names.map((agent) => {
          const field = (key: string) => errors[`agents.${agent}.${key}`];
          return (
            <Provider
              key={agent}
              agent={agent}
              settings={config.agents[agent]!}
              isDefault={agent === config.defaultAgent}
              open={
                open.has(agent) ||
                Boolean(
                  field('command') ??
                  field('resume') ??
                  field('prompt') ??
                  field('model') ??
                  field('defaultModel'),
                )
              }
              errors={{
                command: field('command'),
                resume: field('resume'),
                prompt: field('prompt'),
                model: field('model'),
                defaultModel: field('defaultModel'),
              }}
              onToggle={() => toggle(agent)}
              setAgent={(key, change) => setAgent(agent, key, change)}
              onRemove={() => void removeAgent(agent)}
            />
          );
        })}
      </div>
      <form
        className={styles.addRow}
        onSubmit={(event) => {
          event.preventDefault();
          addAgent();
        }}
      >
        <input
          className={styles.input}
          aria-label="New agent name"
          placeholder="Agent name"
          spellCheck={false}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" size="sm">
          Add agent
        </Button>
      </form>
      <ErrorText error={nameError ?? errors.agents ?? null} />
    </>
  );
}

const warnAboutCommand = (command: string) =>
  startsMoreThanAgent(command)
    ? 'This command does more than start the agent, so sessionhub can miss that the agent needs you.'
    : undefined;

function Provider({
  agent,
  settings,
  isDefault,
  open,
  errors,
  onToggle,
  setAgent,
  onRemove,
}: {
  agent: string;
  settings: AgentConfig;
  isDefault: boolean;
  open: boolean;
  errors: Partial<Record<keyof AgentConfig, string>>;
  onToggle: () => void;
  setAgent: (
    key: string,
    change: (agent: AgentConfig) => AgentConfig,
  ) => ReturnType<SectionProps['save']>;
  onRemove: () => void;
}) {
  const nameId = useId();
  const summaryId = useId();
  const bodyId = useId();
  return (
    <div>
      <button
        type="button"
        className={styles.providerHead}
        aria-expanded={open}
        aria-controls={bodyId}
        aria-labelledby={nameId}
        aria-describedby={summaryId}
        onClick={onToggle}
      >
        <span className={`${styles.chevron} ${open ? styles.chevronOpen : ''}`} aria-hidden="true">
          <Icon name="chevron" size={12} />
        </span>
        <AgentIcon agent={agent} command={settings.command} size={16} />
        <span id={nameId} className={styles.agentName}>
          {agent}
        </span>
        <span id={summaryId} className={styles.providerSummary}>
          {isDefault && <span className={styles.defaultMark}>Default</span>}
          <code className={styles.providerCommand}>{settings.command}</code>
          {settings.resume === null && <span className={styles.hint}>cannot resume</span>}
        </span>
      </button>
      <div
        id={bodyId}
        role="group"
        hidden={!open}
        aria-labelledby={nameId}
        className={styles.providerBody}
      >
        <TextSetting
          explicitSave
          label="Start command"
          hint="Start the agent directly. Pipes and wrapper scripts can hide its state from sessionhub."
          warn={warnAboutCommand}
          value={settings.command}
          error={errors.command}
          onSave={(command) => setAgent('command', (value) => ({ ...value, command }))}
        />
        <TextSetting
          explicitSave
          label="Resume command"
          hint="{id} is the session id of the agent. Leave it empty when the agent cannot resume."
          warn={warnAboutCommand}
          value={settings.resume ?? ''}
          error={errors.resume}
          onSave={(resume) =>
            setAgent('resume', (value) => ({ ...value, resume: resume.trim() || null }))
          }
        />
        <TextSetting
          explicitSave
          label="Prompt arguments"
          hint="Such as -- {prompt}. Empty gives the prompt as the only argument."
          value={settings.prompt ?? ''}
          error={errors.prompt}
          onSave={(prompt) =>
            setAgent('prompt', ({ prompt: _old, ...value }) =>
              prompt.trim() ? { ...value, prompt } : value,
            )
          }
        />
        {open && (agent === 'claude' || agent === 'codex' || agent === 'gemini') && (
          <DefaultModel
            agent={agent}
            command={settings.command}
            value={settings.defaultModel ?? ''}
            error={errors.defaultModel}
            onSave={(defaultModel) =>
              setAgent('defaultModel', ({ defaultModel: _old, ...value }) =>
                defaultModel.trim() ? { ...value, defaultModel } : value,
              )
            }
          />
        )}
        <TextSetting
          explicitSave
          label="Model arguments"
          hint="Such as --model {model}, for a session that starts with a model. Empty uses those of the built-in agent with the same name and command."
          value={settings.model ?? ''}
          error={errors.model}
          onSave={(model) =>
            setAgent('model', ({ model: _old, ...value }) =>
              model.trim() ? { ...value, model } : value,
            )
          }
        />
        <div className={styles.providerActions}>
          <Button
            size="sm"
            variant="ghost"
            disabled={isDefault}
            title={isDefault ? 'Choose another default agent first' : undefined}
            onClick={onRemove}
          >
            Remove {agent}
          </Button>
        </div>
      </div>
    </div>
  );
}
