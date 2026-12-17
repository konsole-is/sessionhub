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
import { AutoFixSection } from './AutoFixSection.tsx';
import { GitSection } from './GitSection.tsx';
import { NotificationsSection } from './NotificationsSection.tsx';
import { SettingsGroup } from './SettingsGroup.tsx';
import { SpeechSection } from './SpeechSection.tsx';
import { settingsTabs, type SectionId } from './tabs.ts';
import styles from './Settings.module.css';

export type { SectionId };

const sections = settingsTabs;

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
  const current = sections.find((item) => item.id === section)!;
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
          <div className={styles.tabHead}>
            <h2 className={styles.tabTitle}>{current.label}</h2>
            <p className={styles.tabDescription}>{current.description}</p>
          </div>
          {config.error && <ErrorText error={config.error.message} />}
          {!props && !config.error && <p className={styles.hint}>Reading the configuration</p>}
          {props && <Section id={section} props={props} onOpen={setSection} />}
        </div>
      </div>
    </main>
  );
}

/** The groups of the tab `id`. `onOpen` opens another tab. */
function Section({
  id,
  props,
  onOpen,
}: {
  id: SectionId;
  props: SectionProps;
  onOpen: (id: SectionId) => void;
}) {
  const { config, save, errors } = props;
  switch (id) {
    case 'general':
      return <General {...props} />;
    case 'agents':
      return <Agents {...props} />;
    case 'terminal':
      return <Terminal {...props} />;
    case 'speech':
      return (
        <SpeechSection
          model={config.speech.model}
          error={errors['speech.model']}
          onSave={(model) =>
            save('speech.model', (current) => ({
              ...current,
              speech: { ...current.speech, model },
            }))
          }
        />
      );
    case 'windows':
      return <Windows {...props} />;
    case 'notifications':
      return <NotificationsSection {...props} />;
    case 'git':
      return <GitSection {...props} onOpenAutoFix={() => onOpen('autofix')} />;
    case 'autofix':
      return <AutoFixSection {...props} />;
    case 'repositories':
      return <RepositoriesSection {...props} />;
    case 'prompts':
      return (
        <SettingsGroup id="saved-prompts" card={false}>
          <PromptsSection
            prompts={config.prompts}
            error={errors.prompts}
            onSave={(edit) =>
              save('prompts', (current) => ({ ...current, prompts: edit(current.prompts) }))
            }
          />
        </SettingsGroup>
      );
    case 'shortcuts':
      return (
        <SettingsGroup id="shortcut-keys" card={false}>
          <ShortcutsSection
            shortcuts={config.shortcuts}
            error={errors.shortcuts}
            onSave={(shortcuts) => save('shortcuts', (current) => ({ ...current, shortcuts }))}
          />
        </SettingsGroup>
      );
  }
}

function General({ config, save, errors }: SectionProps) {
  return (
    <>
      <SettingsGroup id="launcher">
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
      </SettingsGroup>
      <SettingsGroup id="apps">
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
      </SettingsGroup>
      <SettingsGroup id="claude">
        <FolderList
          label="Claude configuration folders"
          hint="sessionhub reads the sessions of these folders and checks their hooks."
          folders={config.claudeConfigDirs}
          error={errors.claudeConfigDirs}
          onSave={(claudeConfigDirs) =>
            save('claudeConfigDirs', (current) => ({ ...current, claudeConfigDirs }))
          }
        />
      </SettingsGroup>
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
      <SettingsGroup id="providers">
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
                  setAgent(agent, 'resume', (value) => ({
                    ...value,
                    resume: resume.trim() || null,
                  }))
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
      </SettingsGroup>
      <SettingsGroup id="new-sessions">
        <SelectSetting
          label="Default agent"
          value={config.defaultAgent}
          options={names.map((agent) => ({ value: agent, label: agent }))}
          error={errors.defaultAgent}
          onSave={(defaultAgent) =>
            save('defaultAgent', (current) => ({ ...current, defaultAgent }))
          }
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
      </SettingsGroup>
      <SettingsGroup id="instructions">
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
      </SettingsGroup>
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
      <SettingsGroup id="text">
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
      </SettingsGroup>
      <SettingsGroup id="mouse">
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
      </SettingsGroup>
      <SettingsGroup id="shells">
        <RadioSetting
          label="Most shell rows"
          hint="More shells open as tabs in the rows."
          value={config.terminal.shellRows}
          options={[1, 2, 3, 4].map((count) => ({ value: count, label: String(count) }))}
          error={errors['terminal.shellRows']}
          onSave={(value) => setTerminal('shellRows', value)}
        />
      </SettingsGroup>
    </>
  );
}

function Windows({ config, save, errors }: SectionProps) {
  return (
    <>
      <SettingsGroup id="floating-panel">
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
            faded={!config.panelOnMinimize}
            onSave={(floatingPanelX11) =>
              save('floatingPanelX11', (current) => ({ ...current, floatingPanelX11 }))
            }
          />
        )}
      </SettingsGroup>
    </>
  );
}
