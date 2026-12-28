import type { QueryClient } from '@tanstack/react-query';
import type { Artifact, FileLocation, Workspace } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { fetchFolders } from '../../api/queries.ts';
import type { IconName } from '../../components/Icon.tsx';
import type { OpenPlace } from '../../../shared/bridge.ts';
import { isHtmlFile, usesDesktopViewer } from '../../../shared/viewer.ts';

/** A file that a link of a session names, and that exists. */
export interface FileLink extends FileLocation {
  line: number | null;
  /** True when the Changes tab lists the file. */
  changed: boolean;
}

/** What the reader can show: an artifact of the session, or a file by its path. */
export type ReadableFile = Artifact | { path: string; line: number | null };

/** How long the Changes view stays good for a link. A file that changes shows as changed after it. */
export const LINK_TTL_MS = 5000;

export const FILE_UNAVAILABLE = 'File unavailable. It may have moved.';

export const isMarkdownFile = (path: string) => /\.(md|markdown|mdx)$/i.test(path);

export const fullPath = ({ root, path }: FileLocation) => `${root.replace(/[\\/]$/, '')}/${path}`;

/** Whether the Changes tab lists each of `locations`. Without an answer from the daemon, it lists none. */
export async function changedFiles(
  client: QueryClient,
  sessionId: string,
  locations: FileLocation[],
): Promise<(location: FileLocation) => boolean> {
  const roots = [...new Set(locations.filter(({ outside }) => !outside).map(({ root }) => root))];
  if (roots.length === 0) return () => false;
  let workspaces: Workspace[];
  try {
    // Nothing else refetches a stale view while the Changes tab has not opened.
    workspaces = await fetchFolders(client, sessionId, roots, LINK_TTL_MS);
  } catch {
    return () => false;
  }
  return (location) =>
    workspaces.some(
      (workspace) =>
        workspace.root === location.root &&
        workspace.changes.some((change) =>
          change.files.some((file) => file.path === location.path),
        ),
    );
}

/** Where the file at `path` is, from the repository root of the session. Null when there is none to open. */
export async function locateFile(sessionId: string, path: string): Promise<FileLocation | null> {
  try {
    return (await request('files.locate', { sessionId, paths: [path], outside: true }))[0] ?? null;
  } catch {
    return null;
  }
}

/** As `locateFile`, with whether the Changes tab lists the file. */
export async function findFile(
  client: QueryClient,
  sessionId: string,
  path: string,
  line: number | null = null,
): Promise<FileLink | null> {
  const location = await locateFile(sessionId, path);
  if (!location) return null;
  const changed = (await changedFiles(client, sessionId, [location]))(location);
  return { ...location, line, changed };
}

export interface FileChoice {
  id: 'read' | 'view' | 'changes' | 'browser' | 'editor' | 'folder';
  label: string;
  icon: IconName;
  run: () => Promise<unknown> | void;
}

/** The places where the owner can open a file, in the order that the app offers them. */
export function fileChoices(
  file: FileLink,
  {
    sessionId,
    read,
    showChanges,
  }: {
    sessionId: string;
    /** Left out where the reader already shows the file. */
    read?: () => void;
    showChanges: (path: string, line?: number) => void;
  },
): FileChoice[] {
  const path = fullPath(file);
  const media = usesDesktopViewer(path);
  const openIn = async (place: OpenPlace, ...line: [number?]) => {
    // An agent can put a link to another share in place of the file while the menu is open.
    if (!(await locateFile(sessionId, path))) throw new Error(FILE_UNAVAILABLE);
    await bridge().openPathIn(place, path, ...line);
  };
  const choices: Array<FileChoice | false | undefined> = [
    media
      ? { id: 'view', label: 'Open', icon: 'external', run: () => openIn('viewer') }
      : read && { id: 'read', label: 'Read here', icon: 'document', run: read },
    file.changed && {
      id: 'changes',
      label: 'See in Changes',
      icon: 'list',
      run: () => showChanges(path, file.line ?? undefined),
    },
    isHtmlFile(path) && {
      id: 'browser',
      label: 'Open in browser',
      icon: 'browser',
      run: () => openIn('browser'),
    },
    !media && {
      id: 'editor',
      label: 'Open in editor',
      icon: 'editor',
      // The daemon starts the editor in the folder of the session, but knows no other folder.
      run: () =>
        file.outside
          ? openIn('editor', file.line ?? 1)
          : request('files.openInEditor', {
              sessionId,
              root: file.root,
              path: file.path,
              line: file.line ?? 1,
            }),
    },
    {
      id: 'folder',
      label: 'Show in folder',
      icon: 'folder',
      run: () => openIn('folder'),
    },
  ];
  return choices.filter((choice): choice is FileChoice => Boolean(choice));
}
