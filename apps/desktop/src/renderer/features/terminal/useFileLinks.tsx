import { useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useMemo, useRef } from 'react';
import type { FileLocation } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { FileMenuContext, type Point } from '../files/FileMenu.tsx';
import { changedFiles, LINK_TTL_MS, type FileLink } from '../files/linked-file.ts';
import { findPaths, pathOfFileUrl } from './file-links.ts';
import { isWindows } from '../../platform.ts';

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
  /** Asks the owner where to open the file, with a menu at `at`. Null opens nothing. */
  open(link: FileLink | Promise<FileLink | null>, at: Point): void;
}

/** The size at which the cache drops its expired answers, so a long session does not grow it. */
const MAX_CACHED_PATHS = 500;

/** Links from the paths in a session's terminals to files, in its folders or elsewhere. */
export function useFileLinks(sessionId: string): FileLinkSource {
  const queryClient = useQueryClient();
  const fileMenu = useContext(FileMenuContext);
  // Read through a ref, so that the source stays the same while the parent renders.
  const menu = useRef(fileMenu);
  useEffect(() => {
    menu.current = fileMenu;
  }, [fileMenu]);
  const cache = useRef(new Map<string, { at: number; location: FileLocation | null }>());

  return useMemo<FileLinkSource>(() => {
    const locate = async (terminalId: string, paths: string[]) => {
      const now = Date.now();
      const key = (path: string) => `${terminalId}\0${path}`;
      const fresh = (path: string) => {
        const entry = cache.current.get(key(path));
        return entry && now - entry.at < LINK_TTL_MS ? entry : null;
      };
      const missing = [...new Set(paths)].filter((path) => !fresh(path));
      if (missing.length > 0) {
        const locations = await request('files.locate', {
          terminalId,
          paths: missing,
          outside: true,
        });
        if (cache.current.size > MAX_CACHED_PATHS) {
          for (const [cached, entry] of cache.current)
            if (now - entry.at >= LINK_TTL_MS) cache.current.delete(cached);
        }
        missing.forEach((path, index) =>
          cache.current.set(key(path), { at: now, location: locations[index] ?? null }),
        );
      }
      return paths.map((path) => cache.current.get(key(path))?.location ?? null);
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
        const found = locations.filter((location) => location !== null);
        if (found.length === 0) return [];
        const isChanged = await changedFiles(queryClient, sessionId, found);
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
        const isChanged = await changedFiles(queryClient, sessionId, [location]);
        return { ...location, line: file.line, changed: isChanged(location) };
      },
      open(link, at) {
        void menu.current?.showFound(Promise.resolve(link), at);
      },
    };
  }, [queryClient, sessionId]);
}
