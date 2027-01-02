import { useState, type ReactNode } from 'react';
import {
  isWindowsPath,
  normalizeAbsolutePath,
  sessionWorktreePath,
  splitPath,
  type Config,
  type RepositoryRow,
} from '@sessionhub/protocol';
import { useRepositories } from '../../api/queries.ts';
import { Icon } from '../../components/Icon.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { CheckSetting, SelectSetting, TextAreaSetting, TextSetting } from './fields.tsx';
import type { SectionProps } from './SettingsView.tsx';
import { SettingsGroup } from './SettingsGroup.tsx';
import { ArchivedWorktrees } from './ArchivedWorktrees.tsx';
import styles from './Settings.module.css';

type Worktrees = Config['worktrees'];
type Entry = Worktrees['repositories'][string];
type Choice = 'default' | 'on' | 'off';

// One pattern per line: a git pattern can hold a comma, but not a newline.
const patternsText = (patterns: string[]) => patterns.join('\n');
const patternsList = (text: string) =>
  text
    .split('\n')
    .map((pattern) => pattern.trim())
    .filter(Boolean);

function hasSaveError(errors: SectionProps['errors'], path: string) {
  const id = `worktrees.repositories.${path}`;
  return Boolean(
    errors[`${id}.entry`] || errors[`${id}.copyFiles`] || errors[`${id}.startSessionsInWorktree`],
  );
}

function parentFolder(path: string) {
  const { parent } = splitPath(path);
  return isWindowsPath(path)
    ? normalizeAbsolutePath(parent, true).replaceAll('/', '\\')
    : parent || '/';
}

/**
 * This section edits global worktree settings and per-repository overrides for starting
 * sessions in a worktree and copying ignored files.
 */
export function RepositoriesSection({
  config,
  save,
  errors,
  onCleanupStart,
}: SectionProps & { onCleanupStart: (() => void) | undefined }) {
  const repositories = useRepositories();
  const { worktrees } = config;
  const setWorktrees = <K extends keyof Worktrees>(field: K, value: Worktrees[K]) =>
    save(`worktrees.${field}`, (current) => ({
      ...current,
      worktrees: { ...current.worktrees, [field]: value },
    }));
  /**
   * Changes the entry of the repository at `path`. An entry without an on or off value and
   * without patterns is removed.
   */
  const setEntry = (path: string, field: string, change: (entry: Entry) => Entry | null) =>
    save(`worktrees.repositories.${path}.${field}`, (current) => {
      const all = { ...current.worktrees.repositories };
      const next = change(all[path] ?? {});
      if (next && (next.startSessionsInWorktree !== undefined || next.copyFiles?.length))
        all[path] = next;
      else delete all[path];
      return { ...current, worktrees: { ...current.worktrees, repositories: all } };
    });
  const rows = (repositories.data ?? []).filter(
    (row) => row.found || Object.hasOwn(worktrees.repositories, row.path),
  );
  const folders = Map.groupBy(rows, ({ path }) => {
    const parent = parentFolder(path);
    return isWindowsPath(path) ? parent.toLowerCase() : parent;
  });
  return (
    <>
      <SettingsGroup id="worktrees">
        <CheckSetting
          label="Start new sessions in a worktree"
          hint="sessionhub makes a new worktree and branch for each new session in a git repository."
          checked={worktrees.startSessionsInWorktree}
          error={errors['worktrees.startSessionsInWorktree']}
          onSave={(value) => setWorktrees('startSessionsInWorktree', value)}
        />
        <TextSetting
          label="Folder of a new session worktree"
          hint={`{repoParent} is the folder that holds the repository, {repo} is its folder name and {id} is the short id of the session. For example: ${sessionWorktreePath(worktrees.path, '~/Documents/sessionhub', '3f9a2c1d')}`}
          value={worktrees.path}
          error={errors['worktrees.path']}
          faded={!worktrees.startSessionsInWorktree}
          onSave={(value) => setWorktrees('path', value)}
        />
        <TextAreaSetting
          rows={3}
          label="Files to copy into a new worktree"
          hint="Patterns of files that git ignores, such as .env. Write one pattern on each line."
          value={patternsText(worktrees.copyFiles)}
          error={errors['worktrees.copyFiles']}
          faded={!worktrees.startSessionsInWorktree}
          onSave={(text) => setWorktrees('copyFiles', patternsList(text))}
        />
      </SettingsGroup>
      {onCleanupStart && (
        <SettingsGroup id="archived-worktrees">
          <ArchivedWorktrees onCleanupStart={onCleanupStart} />
        </SettingsGroup>
      )}
      <SettingsGroup id="each-repository" card={rows.length === 0}>
        {repositories.error && <ErrorText error={repositories.error.message} />}
        {repositories.isPending && (
          <p className={`${styles.hint} ${styles.cardNote}`}>Looking for repositories</p>
        )}
        {repositories.data && rows.length === 0 && (
          <p className={`${styles.hint} ${styles.cardNote}`}>
            No repositories in the folders that the launcher searches.
          </p>
        )}
        {Array.from(folders, ([key, siblings]) => {
          const grouped = siblings.length > 1;
          const parent = parentFolder(siblings[0]!.path);
          const label = siblings[0]!.parentLabel ?? parent;
          return (
            <RepositoryFolder
              key={key}
              parent={parent}
              label={grouped ? label : undefined}
              saveFailed={siblings.some(({ path }) => hasSaveError(errors, path))}
            >
              {siblings.map((row) => (
                <Repository
                  key={row.path}
                  row={row}
                  grouped={grouped}
                  entry={worktrees.repositories[row.path]}
                  globalOn={worktrees.startSessionsInWorktree}
                  errors={errors}
                  setEntry={(field, change) => setEntry(row.path, field, change)}
                />
              ))}
            </RepositoryFolder>
          );
        })}
      </SettingsGroup>
    </>
  );
}

function RepositoryFolder({
  parent,
  label,
  saveFailed,
  children,
}: {
  parent: string;
  label: string | undefined;
  saveFailed: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const grouped = label !== undefined;
  return (
    <div className={styles.card} role={grouped ? 'group' : undefined} aria-label={label}>
      {grouped && (
        <h4 className={styles.repositoryFolder} title={parent}>
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <Icon name="folder" size={15} />
            {label}
          </button>
        </h4>
      )}
      <div className={grouped ? styles.siblings : undefined} hidden={grouped && !expanded}>
        {children}
      </div>
      {grouped && !expanded && saveFailed && (
        <div className={`${styles.cardNote} ${styles.error}`} role="alert">
          Save failed
        </div>
      )}
    </div>
  );
}

const providers = {
  github: { icon: 'github', label: 'GitHub' },
  gitlab: { icon: 'gitlab', label: 'GitLab' },
  bitbucket: { icon: 'bitbucket', label: 'Bitbucket' },
  local: { icon: 'computer', label: 'Local only' },
  other: { icon: 'branch', label: 'Git remote' },
  unknown: { icon: 'branch', label: 'Provider unavailable' },
} as const;

function Repository({
  row,
  grouped,
  entry,
  globalOn,
  errors,
  setEntry,
}: {
  row: RepositoryRow;
  grouped: boolean;
  entry: Entry | undefined;
  globalOn: boolean;
  errors: SectionProps['errors'];
  setEntry: (
    field: string,
    change: (entry: Entry) => Entry | null,
  ) => ReturnType<SectionProps['save']>;
}) {
  const [expanded, setExpanded] = useState(false);
  const provider = providers[row.provider ?? 'unknown'];
  const count = entry?.copyFiles?.length ?? 0;
  const override = entry?.startSessionsInWorktree;
  const choice: Choice = override === undefined ? 'default' : override ? 'on' : 'off';
  const error = (field: string) => errors[`worktrees.repositories.${row.path}.${field}`];
  return (
    <div role="group" aria-label={row.name}>
      <button
        type="button"
        className={styles.repositorySummary}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span
          className={styles.provider}
          role="img"
          aria-hidden={row.provider === 'local'}
          aria-label={provider.label}
          title={provider.label}
        >
          <Icon name={provider.icon} size={18} />
        </span>
        <span className={styles.repositoryInfo}>
          <span>
            <strong>{row.name}</strong>
            {row.provider === 'local' && <span className={styles.localOnly}>{provider.label}</span>}
          </span>
          {(!grouped || expanded) && (
            <span className={styles.path} title={row.path}>
              {row.path}
            </span>
          )}
        </span>
        <span className={styles.repositoryStatus}>
          {!row.found && <span>Repository not found</span>}
          {(row.provider === 'gitlab' ||
            row.provider === 'bitbucket' ||
            row.provider === 'other') && (
            <span
              className={styles.providerWarning}
              title="You can still use worktrees and local Git commands."
            >
              <Icon name="warning" size={14} />
              Unsupported provider
            </span>
          )}
          {override === undefined && !count && <span>Defaults</span>}
          {override !== undefined && <span className={styles.override}>Worktrees {choice}</span>}
          {count > 0 && (
            <span className={styles.override}>
              +{count} {count === 1 ? 'pattern' : 'patterns'}
            </span>
          )}
          {hasSaveError(errors, row.path) && <span className={styles.error}>Save failed</span>}
        </span>
      </button>
      <div className={styles.repository} hidden={!expanded}>
        {!row.found && (
          <p className={`${styles.hint} ${styles.missingRepository}`}>
            The launcher didn’t find this repository in the folders it searches. Its settings stay
            here until you remove them.
          </p>
        )}
        <SelectSetting<Choice>
          label="New sessions in a worktree"
          value={choice}
          options={[
            { value: 'default', label: `Default (${globalOn ? 'on' : 'off'})` },
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
          error={error('startSessionsInWorktree')}
          onSave={(value) =>
            setEntry('startSessionsInWorktree', ({ startSessionsInWorktree: _old, ...rest }) =>
              value === 'default' ? rest : { ...rest, startSessionsInWorktree: value === 'on' },
            )
          }
        />
        <TextAreaSetting
          rows={3}
          label="More files to copy"
          hint="Add to the global list, one pattern per line."
          value={patternsText(entry?.copyFiles ?? [])}
          error={error('copyFiles')}
          onSave={(text) =>
            setEntry('copyFiles', ({ copyFiles: _old, ...rest }) => {
              const copyFiles = patternsList(text);
              return copyFiles.length ? { ...rest, copyFiles } : rest;
            })
          }
        />
        {entry && (
          <Button size="sm" variant="ghost" onClick={() => void setEntry('entry', () => null)}>
            Remove the settings of {row.name}
          </Button>
        )}
        <ErrorText error={error('entry') ?? null} />
      </div>
    </div>
  );
}
