import { useNavigationDetail } from '../../navigation.ts';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Config } from '@sessionhub/protocol';
import { DEFAULT_AGENT_INSTRUCTIONS } from '@sessionhub/protocol/agent-instructions';
import { bridge } from '../../api/bridge.ts';
import { useConfig, useFeature } from '../../api/queries.ts';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Button } from '../../components/Button.tsx';
import { dialogOrInboxOpen } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { pageZone } from '../../keys/focus-map.ts';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import {
  CheckSetting,
  NumberSetting,
  RadioSetting,
  SelectSetting,
  TextAreaSetting,
  TextSetting,
} from './fields.tsx';
import { FolderList } from './FolderList.tsx';
import { IntegrationsSection } from './IntegrationsSection.tsx';
import { PromptsSection } from './PromptsSection.tsx';
import { Providers } from './Providers.tsx';
import { RepositoriesSection } from './RepositoriesSection.tsx';
import { ReviewsSection } from './ReviewsSection.tsx';
import { ShortcutsSection } from './ShortcutsSection.tsx';
import { AutoFixSection } from './AutoFixSection.tsx';
import { GitSection, OnMark } from './GitSection.tsx';
import { NotificationsSection } from './NotificationsSection.tsx';
import { SearchContext } from './search.ts';
import { SettingsGroup } from './SettingsGroup.tsx';
import { SpeechSection } from './SpeechSection.tsx';
import { ThemesSection } from '../themes/ThemesSection.tsx';
import { trayName } from '../tray/tray-name.ts';
import { settingsTabs, type SectionId } from './tabs.ts';
import { useSave } from './useSave.ts';
import { WalkthroughGroup } from './WalkthroughGroup.tsx';
import { changeZoom } from '../zoom/pending-zoom.ts';
import { ZoomSetting } from './ZoomSetting.tsx';
import styles from './Settings.module.css';

export type { SectionId };

const sections = settingsTabs;

type Save = ReturnType<typeof useSave>['save'];
export interface SectionProps {
  config: Config;
  save: Save;
  errors: Record<string, string>;
}

function supportsCodexFolders(config: Config | undefined) {
  return Array.isArray(config?.codexConfigDirs);
}

/**
 * The Settings page: a sidebar with a search box and the tabs, and the chosen tab beside it.
 * A search shows the matching settings of every tab, and Ctrl F
 * focuses its box. The heading takes the focus when the page opens. Escape, outside a field
 * that holds an edit or a search, and the Back button call onClose.
 */
export function SettingsView({
  onClose,
  backLabel = 'Back',
  initialSection = 'general',
  onRunSetup,
}: {
  onClose: () => void;
  /** The text of the Back button, such as "Back to the session". */
  backLabel?: string;
  /** The section that shows when the page opens. */
  initialSection?: SectionId;
  /** Opens setup. Settings offers no setup without it. */
  onRunSetup?: () => void;
}) {
  const config = useConfig();
  // Read here, because the count of the matches must run again when it changes.
  const canAutoreview = useFeature('autoreview') ?? false;
  const canAutopilot = useFeature('project-autopilot') ?? false;
  const canCleanWorktrees = useFeature('archived-worktrees') ?? false;
  const { save, errors } = useSave();
  const [section, setSection] = useState<SectionId>(initialSection);
  const [keepCleanup, setKeepCleanup] = useState(false);
  const [query, setQuery] = useState('');
  const [counts, setCounts] = useState<Partial<Record<SectionId, number>>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  const tabs = useRef<HTMLUListElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLElement>(null);
  useFocusZone(pageZone, page, () => heading.current?.focus());
  const searching = query.trim() !== '';

  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    // A part of the page that used the key, such as a field or a recording, prevents it.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || dialogOrInboxOpen()) return;
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'f'
      ) {
        event.preventDefault();
        searchBox.current?.focus();
        searchBox.current?.select();
        return;
      }
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // The counts come from the page as it shows: a setting that matches, or a group with words
  // that matches as a whole and counts as one. A row counts by its own hidden attribute, because
  // a group without words updates its own one only after this count.
  useLayoutEffect(() => {
    if (!searching || !panel.current) return;
    const next: Partial<Record<SectionId, number>> = {};
    for (const block of panel.current.querySelectorAll<HTMLElement>('[data-tab]')) {
      const shown = [
        ...block.querySelectorAll<HTMLElement>(
          '[data-setting]:not([hidden]), [data-words]:not([hidden])',
        ),
      ].filter((item) => !(item.hasAttribute('data-setting') && item.closest('[data-words]')));
      next[block.dataset.tab as SectionId] = shown.length;
    }
    setCounts((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  }, [query, searching, config.data, canAutoreview, canAutopilot, canCleanWorktrees]);

  const remember = useNavigationDetail({ kind: 'settings', section, query }, (saved) => {
    setSection(saved.section);
    setQuery(saved.query);
  });
  const openTab = (id: SectionId) => {
    if (searching || section !== id) remember?.();
    setQuery('');
    setSection(id);
    if (panel.current) panel.current.scrollTop = 0;
  };
  // A button in the panel that opens a tab leaves the page with it, so the focus goes to the tab.
  const openTabFromPanel = (id: SectionId) => {
    openTab(id);
    const buttons = tabs.current?.querySelectorAll<HTMLElement>('[data-tab-button]');
    buttons?.[sections.findIndex((item) => item.id === id)]?.focus();
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = sections.findIndex((item) => item.id === section);
    const target =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? Math.min(index + 1, sections.length - 1)
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? Math.max(index - 1, 0)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? sections.length - 1
              : null;
    if (target === null || !(event.target as HTMLElement).hasAttribute('data-tab-button')) return;
    event.preventDefault();
    openTab(sections[target]!.id);
    tabs.current?.querySelectorAll<HTMLElement>('[data-tab-button]')[target]?.focus();
  };

  const props = config.data && { config: config.data, save, errors };
  const current = sections.find((item) => item.id === section)!;
  const total = Object.values(counts).reduce((sum, count) => sum + (count ?? 0), 0);
  return (
    <main ref={page} data-section="settings" className={styles.page}>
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
        <nav aria-label="Settings sections" className={styles.sections}>
          <div className={styles.searchBox}>
            <Icon name="search" size={13} />
            <input
              ref={searchBox}
              type="search"
              aria-label="Search settings"
              placeholder="Search settings"
              spellCheck={false}
              className={styles.searchInput}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) {
                  event.preventDefault();
                  setQuery('');
                }
              }}
            />
          </div>
          <ul ref={tabs} className={styles.tabList} onKeyDown={onTabKeyDown}>
            {sections.map((item) => {
              const selected = !searching && item.id === section;
              const count = counts[item.id] ?? 0;
              const groups = item.groups.filter(
                (group) =>
                  (group.id !== 'codex' || supportsCodexFolders(config.data)) &&
                  (group.id !== 'archived-worktrees' || canCleanWorktrees),
              );
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    data-tab-button
                    aria-current={selected ? 'page' : undefined}
                    aria-describedby={
                      searching
                        ? count > 0
                          ? `settings-count-${item.id}`
                          : undefined
                        : item.id === 'autofix' && config.data
                          ? 'settings-autofix-mark'
                          : undefined
                    }
                    tabIndex={item.id === section ? 0 : -1}
                    className={`${styles.section} ${searching && count === 0 ? styles.sectionDim : ''}`}
                    onClick={() => openTab(item.id)}
                  >
                    <span className={styles.sectionLabel}>{item.label}</span>
                    {searching
                      ? count > 0 && (
                          <span
                            id={`settings-count-${item.id}`}
                            aria-hidden="true"
                            className={styles.count}
                          >
                            {count === 1 ? '1 match' : `${count} matches`}
                          </span>
                        )
                      : item.id === 'autofix' &&
                        config.data && (
                          <span id="settings-autofix-mark" aria-hidden="true">
                            <OnMark on={config.data.reviews.autoFix} />
                          </span>
                        )}
                  </button>
                  {selected && (
                    <ul className={styles.groupLinks}>
                      {groups.map((group) => (
                        <li key={group.id}>
                          <a
                            href={`#settings-${group.id}`}
                            className={styles.groupLink}
                            onClick={(event) => {
                              event.preventDefault();
                              document
                                .getElementById(`settings-${group.id}`)
                                ?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
                            }}
                          >
                            {group.title}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </nav>
        <div ref={panel} data-main-scroller className={styles.panel}>
          <SearchContext.Provider value={{ query, whole: false }}>
            <div className={styles.tabHead}>
              <h2 className={styles.tabTitle}>{searching ? 'Search' : current.label}</h2>
              <p className={styles.tabDescription}>
                {!searching
                  ? current.description
                  : props && total === 0
                    ? 'No setting matches.'
                    : `Settings that match “${query.trim()}”.`}
              </p>
              <span role="status" className={styles.srOnly}>
                {searching && props
                  ? total === 0
                    ? 'No setting matches.'
                    : total === 1
                      ? '1 setting matches.'
                      : `${total} settings match.`
                  : ''}
              </span>
            </div>
            {config.error && <ErrorText error={config.error.message} />}
            {!props && !config.error && <p className={styles.hint}>Reading the configuration</p>}
            {/* The open tab keeps its place when a search starts, so a text that it holds stays. */}
            {props &&
              sections.map(
                (item) =>
                  (searching ||
                    item.id === section ||
                    (item.id === 'repositories' && keepCleanup)) && (
                    <div
                      key={item.id}
                      data-tab={item.id}
                      hidden={searching ? counts[item.id] === 0 : item.id !== section}
                      className={searching ? styles.searchTab : styles.tabBlock}
                    >
                      {searching && (
                        <button
                          type="button"
                          className={styles.searchTabTitle}
                          onClick={() => openTabFromPanel(item.id)}
                        >
                          {item.label}
                          <Icon name="chevron" size={12} />
                        </button>
                      )}
                      <Section
                        id={item.id}
                        props={props}
                        canAutoreview={canAutoreview}
                        canAutopilot={canAutopilot}
                        onCleanupStart={canCleanWorktrees ? () => setKeepCleanup(true) : undefined}
                        onOpen={openTabFromPanel}
                        onRunSetup={onRunSetup}
                      />
                    </div>
                  ),
              )}
          </SearchContext.Provider>
        </div>
      </div>
    </main>
  );
}

/** The groups of the tab `id`. `onOpen` opens another tab. */
function Section({
  id,
  props,
  canAutoreview,
  canAutopilot,
  onCleanupStart,
  onOpen,
  onRunSetup,
}: {
  id: SectionId;
  props: SectionProps;
  canAutoreview: boolean;
  canAutopilot: boolean;
  onCleanupStart: (() => void) | undefined;
  onOpen: (id: SectionId) => void;
  onRunSetup: (() => void) | undefined;
}) {
  const { config, save, errors } = props;
  switch (id) {
    case 'general':
      return <General {...props} onRunSetup={onRunSetup} />;
    case 'themes':
      return <ThemesSection {...props} />;
    case 'agents':
      return <Agents {...props} canAutopilot={canAutopilot} />;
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
          muteOthers={config.speech.muteOthers}
          muteOthersError={errors['speech.muteOthers']}
          onSaveMuteOthers={(muteOthers) =>
            save('speech.muteOthers', (current) => ({
              ...current,
              speech: { ...current.speech, muteOthers },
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
    case 'reviews':
      return <ReviewsSection {...props} canAutoreview={canAutoreview} />;
    case 'repositories':
      return <RepositoriesSection {...props} onCleanupStart={onCleanupStart} />;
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
            onSave={(edit) =>
              save('shortcuts', (current) => ({ ...current, shortcuts: edit(current.shortcuts) }))
            }
          />
        </SettingsGroup>
      );
  }
}

/** What the zoom does, and the keys that change it. A key that is off is left out. */
function useZoomHint(): string {
  const { label } = useShortcuts();
  const steps = [label('zoomIn'), label('zoomOut')].filter(Boolean);
  const reset = label('zoomReset');
  const change = `${steps.join(' and ')} ${steps.length > 1 ? 'change' : 'changes'} it from anywhere`;
  const keys =
    steps.length > 0
      ? reset
        ? ` ${change}, and ${reset} resets it.`
        : ` ${change}.`
      : reset
        ? ` ${reset} resets it from anywhere.`
        : '';
  return `Makes everything in sessionhub bigger or smaller.${keys}`;
}

function General({
  config,
  save,
  errors,
  onRunSetup,
}: SectionProps & { onRunSetup: (() => void) | undefined }) {
  const zoomHint = useZoomHint();
  return (
    <>
      <SettingsGroup id="accessibility">
        {/* An older daemon sends no value, and it drops the setting from a save. */}
        {config.zoom === undefined ? (
          <p className={`${styles.hint} ${styles.cardNote}`}>
            Restart the daemon to change this setting.
          </p>
        ) : (
          <ZoomSetting
            value={config.zoom}
            hint={zoomHint}
            error={errors.zoom}
            onSave={(zoom, from) => save('zoom', changeZoom(zoom, from))}
          />
        )}
      </SettingsGroup>
      <SettingsGroup id="launcher">
        <FolderList
          label="Folders that the launcher searches"
          folders={config.roots}
          error={errors.roots}
          onSave={(edit) =>
            save('roots', (current) => ({ ...current, roots: edit(current.roots) }))
          }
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
          onSave={(edit) =>
            save('pinned', (current) => ({ ...current, pinned: edit(current.pinned) }))
          }
        />
        {config.sessionLoadingAnimations !== undefined && (
          <CheckSetting
            label="Session loading animations"
            hint="Animate the octopus while a session starts. Turn this off to open the terminal as soon as it’s ready."
            checked={config.sessionLoadingAnimations}
            error={errors.sessionLoadingAnimations}
            onSave={(sessionLoadingAnimations) =>
              save('sessionLoadingAnimations', (current) => ({
                ...current,
                sessionLoadingAnimations,
              }))
            }
          />
        )}
      </SettingsGroup>
      <SettingsGroup id="apps">
        <TextSetting
          explicitSave
          label="Editor command"
          hint="{file} and {line} are replaced. A change asks for your approval."
          value={config.editor}
          error={errors.editor}
          onSave={(editor) => save('editor', (current) => ({ ...current, editor }))}
        />
        <TextSetting
          explicitSave
          label="External terminal command"
          hint="{dir} is replaced. A change asks for your approval."
          value={config.externalTerminal}
          error={errors.externalTerminal}
          onSave={(externalTerminal) =>
            save('externalTerminal', (current) => ({ ...current, externalTerminal }))
          }
        />
      </SettingsGroup>
      <WalkthroughGroup onRunSetup={onRunSetup} />
    </>
  );
}

function Agents(props: SectionProps & { canAutopilot: boolean }) {
  const { config, save, errors } = props;
  return (
    <>
      <SettingsGroup id="providers" card={false}>
        <Providers {...props} />
      </SettingsGroup>
      <SettingsGroup id="claude">
        <FolderList
          label="Claude configuration folders"
          hint="sessionhub reads the sessions of these folders and checks their hooks."
          folders={config.claudeConfigDirs}
          error={errors.claudeConfigDirs}
          onSave={(edit) =>
            save('claudeConfigDirs', (current) => ({
              ...current,
              claudeConfigDirs: edit(current.claudeConfigDirs),
            }))
          }
        />
      </SettingsGroup>
      {supportsCodexFolders(config) && (
        <SettingsGroup id="codex">
          <FolderList
            label="Extra Codex configuration folders"
            hint="Add folders such as ~/.codex-work to check them in Integrations. Removing a folder here leaves its integration in place."
            folders={config.codexConfigDirs}
            error={errors.codexConfigDirs}
            onSave={(edit) =>
              save('codexConfigDirs', (current) => ({
                ...current,
                codexConfigDirs: edit(current.codexConfigDirs),
              }))
            }
          />
        </SettingsGroup>
      )}
      <IntegrationsSection />
      <SettingsGroup id="new-sessions">
        <SelectSetting
          label="Default agent"
          value={config.defaultAgent}
          options={Object.entries(config.agents).map(([agent, { command }]) => ({
            value: agent,
            label: agent,
            icon: <AgentIcon agent={agent} command={command} />,
          }))}
          error={errors.defaultAgent}
          onSave={(defaultAgent) =>
            save('defaultAgent', (current) => ({ ...current, defaultAgent }))
          }
        />
        <CheckSetting
          label="Remind the agent to report its work at the end of a turn"
          hint="Remind Claude Code, Codex and Gemini once per turn when changes lack an explanation or a status report."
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
          hint="Claude Code, Codex and Gemini receive these instructions when a session starts or reopens. Codex also receives them after compaction."
          value={config.agentInstructions}
          defaultValue={DEFAULT_AGENT_INSTRUCTIONS}
          error={errors.agentInstructions}
          onSave={(agentInstructions) =>
            save('agentInstructions', (current) => ({ ...current, agentInstructions }))
          }
        />
        {props.canAutopilot && config.autopilotPrompt !== undefined && (
          <TextAreaSetting
            label="Default autopilot prompt"
            hint="Extra instructions for new sessions that autopilot starts. Each project can set its own prompt."
            value={config.autopilotPrompt}
            error={errors.autopilotPrompt}
            onSave={(autopilotPrompt) =>
              save('autopilotPrompt', (current) => ({ ...current, autopilotPrompt }))
            }
          />
        )}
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
      <SettingsGroup id="tray">
        {/* An older daemon sends no value, and it drops the setting from a save. */}
        {config.closeToTray === undefined ? (
          <p className={styles.hint}>Restart the daemon to change this setting.</p>
        ) : (
          <CheckSetting
            label={`Keep sessionhub in the ${trayName(bridge().platform)} when the window closes`}
            hint="You then still get notifications. When it is off, closing the window ends sessionhub, unless the floating panel is open. Your agents keep working either way."
            checked={config.closeToTray}
            error={errors.closeToTray}
            onSave={(closeToTray) =>
              save('closeToTray', (current) => ({ ...current, closeToTray }))
            }
          />
        )}
      </SettingsGroup>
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
