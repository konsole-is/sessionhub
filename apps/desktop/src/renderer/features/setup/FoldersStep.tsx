import { useQueryClient } from '@tanstack/react-query';
import type { SetupFolder } from '@sessionhub/protocol';
import { useState } from 'react';
import { bridge } from '../../api/bridge.ts';
import { keys, useSetupFolders } from '../../api/queries.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button, IconButton } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import type { SectionProps } from '../settings/SettingsView.tsx';
import settings from '../settings/Settings.module.css';
import { Note } from './Note.tsx';
import styles from './SetupPage.module.css';

const count = (repositories: number) =>
  repositories === 1 ? '1 repository' : `${repositories} repositories`;

/** The folders that the launcher searches, with the number of repositories in each. */
export function FoldersStep({ config, save, errors }: SectionProps) {
  const client = useQueryClient();
  const { data, error } = useSetupFolders();
  const [pickError, setPickError] = useState<string | null>(null);
  const { roots } = config;
  const known = new Map(data?.map((folder) => [folder.path, folder]));
  const suggested = (data ?? []).filter(
    ({ path, configured }) => !configured && !roots.includes(path),
  );
  const counted = roots.every((path) => known.has(path));
  const total = roots.reduce((sum, path) => sum + (known.get(path)?.added ?? 0), 0);
  const empty = counted && roots.every((path) => known.get(path)?.repositories === 0);

  const change = async (edit: (roots: string[]) => string[]) => {
    const outcome = await save('roots', (current) => ({ ...current, roots: edit(current.roots) }));
    if (outcome !== 'saved') return;
    // An invalidation reuses a first count that still runs, and that one misses the change.
    await client.cancelQueries({ queryKey: keys.setupFolders });
    await client.invalidateQueries({ queryKey: keys.setupFolders });
  };
  const add = (path: string) => change((current) => [...new Set([...current, path])]);
  const pick = async () => {
    setPickError(null);
    try {
      const path = await bridge().pickFolder();
      if (path) await add(path);
    } catch (failure) {
      setPickError((failure as Error).message);
    }
  };

  const result = (folder: SetupFolder | undefined) => {
    if (!folder)
      return <span className={settings.hint}>{error || data === null ? '' : 'Counting…'}</span>;
    if (!folder.exists) return <Badge tone="attention">Folder not found</Badge>;
    return (
      <span className={folder.repositories > 0 ? styles.count : settings.hint}>
        {folder.repositories > 0 ? count(folder.repositories) : 'No repositories'}
      </span>
    );
  };

  return (
    <>
      {empty && (
        <Note attention>
          sessionhub found no repository yet, so there is nothing to open. Add the folder that holds
          your projects.
        </Note>
      )}
      <div className={settings.card}>
        {roots.map((path) => (
          <div key={path} role="group" aria-label={path} className={styles.folder}>
            <Icon name="folder" size={14} />
            <span className={styles.folderPath} title={path}>
              {path}
            </span>
            {result(known.get(path))}
            <IconButton
              label={`Remove ${path}`}
              onClick={() => void change((current) => current.filter((item) => item !== path))}
            >
              <Icon name="close" size={12} />
            </IconButton>
          </div>
        ))}
        <div className={styles.folderFooter}>
          <Button size="sm" onClick={() => void pick()}>
            Choose a folder
          </Button>
          <span role="status" className={styles.total}>
            {counted && total > 0 && `${count(total)} in total`}
          </span>
        </div>
      </div>
      <ErrorText error={pickError ?? errors.roots ?? error?.message ?? null} />
      {suggested.length > 0 && (
        <section aria-labelledby="setup-suggested" className={styles.section}>
          <h2 id="setup-suggested" className={styles.sectionTitle}>
            Also on this computer
          </h2>
          <div className={settings.card}>
            {suggested.map((folder) => (
              <div
                key={folder.path}
                role="group"
                aria-label={folder.path}
                className={styles.folder}
              >
                <Icon name="folder" size={14} />
                <span className={styles.folderPath}>{folder.path}</span>
                {result(folder)}
                <Button
                  size="sm"
                  variant="primary"
                  aria-label={`Add ${folder.path}`}
                  onClick={() => void add(folder.path)}
                >
                  Add
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}
      {bridge().platform === 'darwin' && (
        <Note>
          macOS can ask you to let sessionhub read a folder such as Documents. sessionhub needs that
          to find your repositories. It never searches your Desktop, your Downloads or your whole
          home folder on its own.
        </Note>
      )}
    </>
  );
}
