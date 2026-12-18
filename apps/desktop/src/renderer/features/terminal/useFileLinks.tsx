import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChangesView, FileLocation } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { changesQuery } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { findPaths, pathOfFileUrl } from './file-links.ts';
import styles from './Terminal.module.css';
import { isWindows } from '../../platform.ts';

/** A file of the session that a terminal names. */
export interface FileLink {
  root: string;
  path: string;
  line: number | null;
  /** True when the Changes tab lists the file. */
  changed: boolean;
}

/** A link in a line of terminal text, by the string indexes of its text. */
export interface FoundLink {
  start: number;
  end: number;
  link: FileLink;
}

/** What a terminal pane asks of its session about the paths that it shows. */
export interface FileLinkSource {
  find(terminalId: string, text: string): Promise<FoundLink[]>;
  /** The file of an OSC 8 `file://` link. */
  findUrl(terminalId: string, url: string): Promise<FileLink | null>;
  open(link: FileLink): void;
}

/**
 * How long an answer of `files.locate`, and the Changes view, stay good. A file that the agent
 * makes or changes shows as such a link after it.
 */
const LOCATE_TTL_MS = 5000;
/** The size at which the cache drops its expired answers, so a long session does not grow it. */
const MAX_CACHED_PATHS = 500;

/**
 * Links from the paths in a session's terminals to its files. A changed file opens in the
 * Changes tab through `onOpenFile`. Any other file opens in the editor after the prompt in `dialog`.
 */
export function useFileLinks(
  sessionId: string,
  onOpenFile?: (path: string, line?: number) => void,
): { source: FileLinkSource; dialog: ReactNode } {
  const queryClient = useQueryClient();
  const [prompt, setPrompt] = useState<FileLink | null>(null);
  // Read through a ref, so that the source stays the same while the parent renders.
  const openFile = useRef(onOpenFile);
  useEffect(() => {
    openFile.current = onOpenFile;
  }, [onOpenFile]);
  const cache = useRef(new Map<string, { at: number; location: FileLocation | null }>());

  const source = useMemo<FileLinkSource>(() => {
    const locate = async (terminalId: string, paths: string[]) => {
      const now = Date.now();
      const key = (path: string) => `${terminalId}\0${path}`;
      const fresh = (path: string) => {
        const entry = cache.current.get(key(path));
        return entry && now - entry.at < LOCATE_TTL_MS ? entry : null;
      };
      const missing = [...new Set(paths)].filter((path) => !fresh(path));
      if (missing.length > 0) {
        const locations = await request('files.locate', { terminalId, paths: missing });
        if (cache.current.size > MAX_CACHED_PATHS) {
          for (const [cached, entry] of cache.current)
            if (now - entry.at >= LOCATE_TTL_MS) cache.current.delete(cached);
        }
        missing.forEach((path, index) =>
          cache.current.set(key(path), { at: now, location: locations[index] ?? null }),
        );
      }
      return paths.map((path) => cache.current.get(key(path))?.location ?? null);
    };
    const changedFiles = async () => {
      let view: ChangesView;
      try {
        // A stale view comes again from the daemon. Nothing else refetches it while the
        // Changes tab has not opened.
        view = await queryClient.fetchQuery({
          ...changesQuery(sessionId),
          staleTime: LOCATE_TTL_MS,
        });
      } catch {
        return () => false;
      }
      return (location: FileLocation) =>
        view.workspaces.some(
          (workspace) =>
            workspace.root === location.root &&
            workspace.changes.some((change) =>
              change.files.some((file) => file.path === location.path),
            ),
        );
    };

    return {
      async find(terminalId, text) {
        const matches = findPaths(text, isWindows);
        if (matches.length === 0) return [];
        let locations: Array<FileLocation | null>;
        try {
          locations = await locate(
            terminalId,
            matches.map((match) => match.path),
          );
        } catch {
          return [];
        }
        const isChanged = await changedFiles();
        return matches.flatMap((match, index) => {
          const location = locations[index];
          if (!location) return [];
          const link = { ...location, line: match.line, changed: isChanged(location) };
          return [{ start: match.start, end: match.end, link }];
        });
      },
      async findUrl(terminalId, url) {
        const file = pathOfFileUrl(url);
        if (!file) return null;
        let location: FileLocation | null | undefined;
        try {
          [location] = await locate(terminalId, [file.path]);
        } catch {
          return null;
        }
        if (!location) return null;
        return { ...location, line: file.line, changed: (await changedFiles())(location) };
      },
      open(link) {
        const show = openFile.current;
        if (link.changed && show) show(`${link.root}/${link.path}`, link.line ?? undefined);
        else setPrompt(link);
      },
    };
  }, [queryClient, sessionId]);

  const dialog = prompt ? (
    <OpenInEditorDialog sessionId={sessionId} link={prompt} onClose={() => setPrompt(null)} />
  ) : null;
  return { source, dialog };
}

function OpenInEditorDialog({
  sessionId,
  link,
  onClose,
}: {
  sessionId: string;
  link: FileLink;
  onClose: () => void;
}) {
  const open = useAction();
  const titleId = useId();
  const title = `Open ${link.path} in your editor?`;
  return (
    <Dialog label={title} describedBy={titleId} onClose={onClose} busy={open.busy} width={440}>
      <div className={styles.confirm}>
        <h2 id={titleId} className={styles.confirmTitle}>
          {title}
        </h2>
        <ErrorText error={open.error} />
        <div className={styles.confirmActions}>
          <Button variant="ghost" aria-disabled={open.busy} onClick={() => !open.busy && onClose()}>
            Cancel
          </Button>
          <Button
            variant="primary"
            aria-disabled={open.busy}
            onClick={() =>
              void open
                .run(() =>
                  request('files.openInEditor', {
                    sessionId,
                    root: link.root,
                    path: link.path,
                    line: link.line ?? 1,
                  }),
                )
                .then((ok) => ok && onClose())
            }
          >
            Open
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
