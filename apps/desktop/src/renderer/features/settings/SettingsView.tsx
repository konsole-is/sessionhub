import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AgentConfig, Config } from '@sessionhub/protocol';
import { DEFAULT_AGENT_INSTRUCTIONS } from '@sessionhub/protocol/agent-instructions';
import type { SaveConfigResult } from '../../../shared/bridge.ts';
import { bridge } from '../../api/bridge.ts';
import { keys, useConfig } from '../../api/queries.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import {
  CheckSetting,
  NumberSetting,
  RadioSetting,
  SelectSetting,
  TextAreaSetting,
  TextSetting,
  type SaveOutcome,
} from './fields.tsx';
import { FolderList } from './FolderList.tsx';
import { PromptsSection } from './PromptsSection.tsx';
import { RepositoriesSection } from './RepositoriesSection.tsx';
import { ShortcutsSection } from './ShortcutsSection.tsx';
import { ReviewAlertsSection } from './ReviewAlertsSection.tsx';
import { SpeechSection } from './SpeechSection.tsx';
import styles from './Settings.module.css';

export type SectionId =
  | 'general'
  | 'agents'
  | 'terminal'
  | 'speech'
  | 'windows'
  | 'github'
  | 'reviews'
  | 'repositories'
  | 'shortcuts'
  | 'prompts';

const sections: Array<{ id: SectionId; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'agents', label: 'Agents' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'speech', label: 'Speech' },
  { id: 'windows', label: 'Windows' },
  { id: 'github', label: 'GitHub' },
  { id: 'reviews', label: 'Review alerts' },
  { id: 'repositories', label: 'Repositories' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'prompts', label: 'Prompts' },
];

/**
 * Saves a change to the configuration through the main process, which asks the owner before a
 * changed command is saved. A change applies to the configuration that the last save left, and
 * the saves run one at a time, so a quick second change does not undo the first. `field` names
 * the control that the error of a refused save belongs to.
 */
function useSave() {
  const client = useQueryClient();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const save = useCallback(
    (field: string, change: (config: Config) => Config): Promise<SaveOutcome> => {
      const run = async (): Promise<SaveOutcome> => {
        const current = client.getQueryData<Config>(keys.config);
        if (!current) return 'refused';
        let result: SaveConfigResult;
        try {
          result = await bridge().saveConfig(change(current));
        } catch (error) {
          result = { saved: false, config: null, error: (error as Error).message };
        }
        if (result.config) client.setQueryData(keys.config, result.config);
        setErrors((all) => {
          const next = { ...all };
          delete next[field];
          if (result.error) next[field] = result.error;
          return next;
        });
        return result.saved ? 'saved' : result.error ? 'refused' : 'cancelled';
      };
      const outcome = queue.current.then(run);
      queue.current = outcome.catch(() => {});
      return outcome;
    },
    [client],
  );
  return { save, errors };
}

type Save = ReturnType<typeof useSave>['save'];
export interface SectionProps {
  config: Config;
  save: Save;
  errors: Record<string, string>;
}

/**
 * The Settings page: a list of sections, and the chosen section beside it. Each change saves
 * at once. The heading takes the focus when the page opens. Escape, outside a field that holds
 * an edit, and the Back button call onClose.
 */
export function SettingsView({
  onClose,
  backLabel = 'Back',
  initialSection = 'general',
}: {
  onClose: () => void;
  /** The text of the Back button, such as "Back to the session". */
  backLabel?: string;
  /** The section that shows when the page opens. */
  initialSection?: SectionId;
}) {
  const config = useConfig();
  const { save, errors } = useSave();
  const [section, setSection] = useState<SectionId>(initialSection);
  const heading = useRef<HTMLHeadingElement>(null);
  const tabs = useRef<HTMLDivElement>(null);

  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    // A part of the page that used the key, such as a field or a recording, prevents it.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = sections.findIndex((item) => item.id === section);
    const target =
      event.key === 'ArrowDown'
        ? Math.min(index + 1, sections.length - 1)
        : event.key === 'ArrowUp'
          ? Math.max(index - 1, 0)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? sections.length - 1
              : null;
    if (target === null) return;
    event.preventDefault();
    setSection(sections[target]!.id);
    tabs.current?.querySelectorAll<HTMLElement>('[role="tab"]')[target]?.focus();
  };

  const props = config.data && { config: config.data, save, errors };
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Button variant="ghost" size="sm" onClick={onClose}>
          <Icon name="back" size={14} />
          {backLabel}
        </Button>
        <h1 ref={heading} tabIndex={-1} className={styles.heading}>
          Settings
        </h1>
      </header>
      <div className={styles.body}>
        <div
          ref={tabs}
          role="tablist"
          aria-label="Settings sections"
          aria-orientation="vertical"
          className={styles.sections}
          onKeyDown={onTabKeyDown}
        >
          {sections.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`settings-tab-${item.id}`}
              aria-selected={item.id === section}
              aria-controls="settings-panel"
              tabIndex={item.id === section ? 0 : -1}
              className={styles.section}
              onClick={() => setSection(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id="settings-panel"
          aria-labelledby={`settings-tab-${section}`}
          className={styles.panel}
        >
          {config.error && <ErrorText error={config.error.message} />}
          {!props && !config.error && <p className={styles.hint}>Reading the configuration</p>}
          {props && section === 'general' && <General {...props} />}
          {props && section === 'agents' && <Agents {...props} />}
          {props && section === 'terminal' && <Terminal {...props} />}
          {props && section === 'speech' && (
            <SpeechSection
              model={props.config.speech.model}
              error={errors['speech.model']}
              onSave={(model) =>
                save('speech.model', (current) => ({
                  ...current,
                  speech: { ...current.speech, model },
                }))
              }
            />
          )}
          {props && section === 'windows' && <Windows {...props} />}
          {props && section === 'github' && <GitHub {...props} />}
          {props && section === 'reviews' && (
            <ReviewAlertsSection
              reviews={props.config.reviews}
              errors={errors}
              onSave={(field, change) =>
                save(field, (current) => ({ ...current, reviews: change(current.reviews) }))
              }
            />
          )}
          {props && section === 'repositories' && <RepositoriesSection {...props} />}
          {props && section === 'shortcuts' && (
            <ShortcutsSection
              shortcuts={props.config.shortcuts}
              error={errors.shortcuts}
              onSave={(shortcuts) => save('shortcuts', (current) => ({ ...current, shortcuts }))}
            />
          )}
          {props && section === 'prompts' && (
            <PromptsSection
              prompts={props.config.prompts}
              error={errors.prompts}
              onSave={(edit) =>
                save('prompts', (current) => ({ ...current, prompts: edit(current.prompts) }))
              }
            />
          )}
        </div>
      </div>
    </main>
  );
}

function General({ config, save, errors }: SectionProps) {
  return (
    <>
      <FolderList
        label="Folders that the launcher searches"
        folders={config.roots}
        error={errors.roots}
        onSave={(roots) => save('roots', (current) => ({ ...current, roots }))}
      />
      <NumberSetting
        label="Search depth"
        hint="How many folder levels below each folder the launcher searches, from 1 to 6."
        value={config.scanDepth}
        error={errors.scanDepth}
        onSave={(scanDepth) => save('scanDepth', (current) => ({ ...current, scanDepth }))}
      />
      <FolderList
        label="Pinned folders"
        hint="The launcher always lists these folders, git repositories or not."
        folders={config.pinned}
        error={errors.pinned}
        onSave={(pinned) => save('pinned', (current) => ({ ...current, pinned }))}
      />
      <TextSetting
        label="Editor command"
        hint="{file} and {line} are replaced. A change asks for your approval."
        value={config.editor}
        error={errors.editor}
        onSave={(editor) => save('editor', (current) => ({ ...current, editor }))}
      />
      <TextSetting
        label="External terminal command"
        hint="{dir} is replaced. A change asks for your approval."
        value={config.externalTerminal}
        error={errors.externalTerminal}
        onSave={(externalTerminal) =>
          save('externalTerminal', (current) => ({ ...current, externalTerminal }))
        }
      />
      <FolderList
        label="Claude configuration folders"
        hint="sessionhub reads the sessions of these folders and checks their hooks."
        folders={config.claudeConfigDirs}
        error={errors.claudeConfigDirs}
        onSave={(claudeConfigDirs) =>
          save('claudeConfigDirs', (current) => ({ ...current, claudeConfigDirs }))
        }
      />
    </>
  );
}

function Agents({ config, save, errors }: SectionProps) {
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const names = Object.keys(config.agents);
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
      if (outcome === 'saved') setName('');
    });
  };
  return (
    <>
      <TextAreaSetting
        label="Instructions for each session"
        hint="Added to the system prompt of each session that sessionhub starts, for agents that take them (Claude Code). They come before your global instructions. A change reaches a session when it starts or reopens."
        value={config.agentInstructions}
        defaultValue={DEFAULT_AGENT_INSTRUCTIONS}
        error={errors.agentInstructions}
        onSave={(agentInstructions) =>
          save('agentInstructions', (current) => ({ ...current, agentInstructions }))
        }
      />
      <p className={styles.hint}>
        sessionhub runs these commands. A change to a command asks for your approval first.
      </p>
      {names.map((agent) => {
        const settings = config.agents[agent]!;
        return (
          <fieldset key={agent} className={styles.agent}>
            <legend className={styles.agentName}>{agent}</legend>
            <TextSetting
              label="Start command"
              value={settings.command}
              error={errors[`agents.${agent}.command`]}
              onSave={(command) => setAgent(agent, 'command', (value) => ({ ...value, command }))}
            />
            <TextSetting
              label="Resume command"
              hint="{id} is the session id of the agent. Leave it empty when the agent cannot resume."
              value={settings.resume ?? ''}
              error={errors[`agents.${agent}.resume`]}
              onSave={(resume) =>
                setAgent(agent, 'resume', (value) => ({ ...value, resume: resume.trim() || null }))
              }
            />
            <TextSetting
              label="Prompt arguments"
              hint="Such as -- {prompt}. Empty gives the prompt as the only argument."
              value={settings.prompt ?? ''}
              error={errors[`agents.${agent}.prompt`]}
              onSave={(prompt) =>
                setAgent(agent, 'prompt', ({ prompt: _old, ...value }) =>
                  prompt.trim() ? { ...value, prompt } : value,
                )
              }
            />
            <Button
              size="sm"
              variant="ghost"
              disabled={agent === config.defaultAgent}
              title={
                agent === config.defaultAgent ? 'Choose another default agent first' : undefined
              }
              onClick={() => void removeAgent(agent)}
            >
              Remove {agent}
            </Button>
          </fieldset>
        );
      })}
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
      <SelectSetting
        label="Default agent"
        value={config.defaultAgent}
        options={names.map((agent) => ({ value: agent, label: agent }))}
        error={errors.defaultAgent}
        onSave={(defaultAgent) => save('defaultAgent', (current) => ({ ...current, defaultAgent }))}
      />
      <CheckSetting
        label="Remind the agent to report its work at the end of a turn"
        hint="Only Claude Code agents, once a turn, when they changed files without an explanation or a status report."
        checked={config.remindToReport}
        error={errors.remindToReport}
        onSave={(remindToReport) =>
          save('remindToReport', (current) => ({ ...current, remindToReport }))
        }
      />
    </>
  );
}

function Terminal({ config, save, errors }: SectionProps) {
  const setTerminal = <K extends keyof Config['terminal']>(
    field: K,
    value: Config['terminal'][K],
  ) =>
    save(`terminal.${field}`, (current) => ({
      ...current,
      terminal: { ...current.terminal, [field]: value },
    }));
  return (
    <>
      <NumberSetting
        label="Font size"
        hint="From 8 to 32. Open terminals start again with the new size."
        value={config.terminal.fontSize}
        error={errors['terminal.fontSize']}
        onSave={(value) => setTerminal('fontSize', value)}
      />
      <NumberSetting
        label="Lines kept to scroll back"
        hint="From 1000 to 200000."
        value={config.terminal.scrollback}
        error={errors['terminal.scrollback']}
        onSave={(value) => setTerminal('scrollback', value)}
      />
      <RadioSetting
        label="Right click"
        hint="Without a selection."
        value={config.terminal.rightClick}
        options={[
          { value: 'paste', label: 'Pastes' },
          { value: 'menu', label: 'Opens a menu' },
        ]}
        error={errors['terminal.rightClick']}
        onSave={(value) => setTerminal('rightClick', value)}
      />
      <SelectSetting
        label="Most shell rows"
        hint="More shells open as tabs in the rows."
        value={config.terminal.shellRows}
        options={[1, 2, 3, 4].map((count) => ({ value: count, label: String(count) }))}
        error={errors['terminal.shellRows']}
        onSave={(value) => setTerminal('shellRows', value)}
      />
    </>
  );
}

function Windows({ config, save, errors }: SectionProps) {
  return (
    <>
      <CheckSetting
        label="Show the floating panel when the window is minimized"
        checked={config.panelOnMinimize}
        error={errors.panelOnMinimize}
        onSave={(panelOnMinimize) =>
          save('panelOnMinimize', (current) => ({ ...current, panelOnMinimize }))
        }
      />
      {bridge().platform === 'linux' && (
        <CheckSetting
          label="Run under XWayland, so the floating panel can stay on top"
          hint="Applies when sessionhub starts again."
          checked={config.floatingPanelX11}
          error={errors.floatingPanelX11}
          onSave={(floatingPanelX11) =>
            save('floatingPanelX11', (current) => ({ ...current, floatingPanelX11 }))
          }
        />
      )}
    </>
  );
}

function GitHub({ config, save, errors }: SectionProps) {
  type GithubPoll = Config['hosts']['github'];
  const setGithub = <K extends keyof GithubPoll>(field: K, value: GithubPoll[K]) =>
    save(`hosts.github.${field}`, (current) => ({
      ...current,
      hosts: { ...current.hosts, github: { ...current.hosts.github, [field]: value } },
    }));
  return (
    <>
      <CheckSetting
        label="Check GitHub for the status of pull requests"
        hint="sessionhub reads it with gh."
        checked={config.hosts.github.enabled}
        error={errors['hosts.github.enabled']}
        onSave={(value) => setGithub('enabled', value)}
      />
      <NumberSetting
        label="Minutes between checks of a running session"
        value={config.hosts.github.liveIntervalMinutes}
        error={errors['hosts.github.liveIntervalMinutes']}
        onSave={(value) => setGithub('liveIntervalMinutes', value)}
      />
      <NumberSetting
        label="Minutes between checks of other pull requests"
        value={config.hosts.github.idleIntervalMinutes}
        error={errors['hosts.github.idleIntervalMinutes']}
        onSave={(value) => setGithub('idleIntervalMinutes', value)}
      />
    </>
  );
}
