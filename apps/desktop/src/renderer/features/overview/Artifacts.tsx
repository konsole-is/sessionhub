import { useOpenedArtifacts } from './opened.ts';
import { SharedFileContext } from './FilePage.tsx';
import { clickPoint, FileMenuContext } from '../files/FileMenu.tsx';
import { hasLinkKey } from '../../platform.ts';
import { useContext, useEffect, useRef, useState, type MouseEvent } from 'react';
import { pathBelow, type Artifact, type ArtifactRequest, type Session } from '@sessionhub/protocol';
import { usesDesktopViewer } from '../../../shared/viewer.ts';
import { bridge, request } from '../../api/bridge.ts';
import { useKeyedAction } from '../../api/useAction.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Chip, ChipRow } from '../../components/Chip.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { useArrowList } from '../../keys/useArrowList.ts';
import {
  availableFilters,
  filterArtifacts,
  filterLabels,
  prBadges,
  type ArtifactFilter,
} from './artifacts.ts';
import styles from './Overview.module.css';

const kindLabel: Record<Artifact['kind'], string> = {
  pr: 'PR',
  issue: 'Issue',
  claude: 'Artifact',
  file: 'File',
  other: 'Link',
};

/** A request to show an artifact, with a new nonce for each request. */
export interface ArtifactFocus {
  id: number;
  nonce: number;
}

/** Remembers the chosen filter, for every session and the next start. */
const FILTER = 'sessionhub.artifactFilter';

function readFilter(): ArtifactFilter {
  const stored = localStorage.getItem(FILTER);
  return stored && stored in filterLabels ? (stored as ArtifactFilter) : 'all';
}

export type OtherRequested = { count: number; label: string; open: () => void };

export { useOpenedArtifacts };

export function ReviewBadges({
  includeState = true,
  pr,
  url,
  onOpenThreads,
}: {
  includeState?: boolean;
  pr: Artifact['pr'];
  url: string | null;
  onOpenThreads: (url: string) => void;
}) {
  return (
    pr && (
      <div className={styles.badges}>
        {prBadges(pr, includeState).map((badge) =>
          badge.opensThreads && url ? (
            <button
              key={badge.text}
              type="button"
              className={styles.badgeButton}
              data-artifact-link
              onClick={() => onOpenThreads(url)}
            >
              <Badge tone={badge.tone}>{badge.text}</Badge>
            </button>
          ) : (
            <Badge
              key={badge.text}
              tone={badge.tone}
              {...(badge.title ? { title: badge.title } : {})}
            >
              {badge.text}
            </Badge>
          ),
        )}
      </div>
    )
  );
}

/** The note of the agent with its request, and the button that ends the request. */
export function RequestNote({
  asked,
  targetCount = asked.artifactIds.length,
  onDismiss,
  other,
}: {
  asked: ArtifactRequest;
  targetCount?: number;
  other?: OtherRequested | undefined;
  /** Runs at once, while the button can still hold the focus. */
  onDismiss: () => void;
}) {
  // By request, because the note stays mounted when a new request takes the place of this one.
  const action = useKeyedAction();
  const count = targetCount + (other?.count ?? 0);
  const { sessionId, id: requestId } = asked;
  const key = String(requestId);
  const { busy, error } = action.get(key);
  return (
    <div className={styles.asked} role="status">
      <div>
        <span className={styles.askedFrom}>
          The agent asks you to look at {count === 1 ? 'this artifact' : `these ${count} artifacts`}
        </span>
        {asked.note}
        {other && (
          <div>
            <Button size="sm" onClick={other.open}>
              {other.count} in {other.label}
            </Button>
          </div>
        )}
        <ErrorText error={error} />
      </div>
      <Button
        size="sm"
        aria-disabled={busy}
        onClick={() => {
          onDismiss();
          void action.run(key, () => request('artifacts.dismissRequest', { sessionId, requestId }));
        }}
      >
        Mark as read
      </Button>
    </div>
  );
}

/**
 * Opens an artifact where it belongs. A click with the link key on a file asks the owner
 * where, and `onOpen` runs only once they chose.
 */
export function useArtifactOpener(
  visible: boolean,
  session?: Session,
  onOpenFile?: (path: string) => void,
) {
  const reader = useContext(SharedFileContext);
  const menu = useContext(FileMenuContext);
  const pending = useRef(0);
  useEffect(
    () => () => {
      pending.current++;
    },
    [visible, session?.id],
  );
  async function open(artifact: Artifact, event?: MouseEvent<HTMLElement>, onOpen?: () => void) {
    const click = ++pending.current;
    const { url, path, savedCopy } = artifact;
    const sessionId = session?.id ?? artifact.sessionId;
    if (menu && event && hasLinkKey(event) && path && (artifact.kind === 'file' || !url))
      return menu.showPath(artifact, clickPoint(event), onOpen);
    onOpen?.();
    if (reader && artifact.kind === 'file' && path) return reader.open(artifact);
    if (url) return bridge().openUrl(url);
    if (!path) return;
    if (session && !session.review && !savedCopy && onOpenFile) {
      const result = await request('files.locate', { sessionId: session.id, paths: [path] }).catch(
        () => undefined,
      );
      if (click !== pending.current) return;
      const location = result?.[0];
      if (location) {
        if (usesDesktopViewer(location.path)) return bridge().openPath(sessionId, path);
        return onOpenFile(`${location.root}/${location.path}`);
      }
      if (
        !result &&
        !usesDesktopViewer(path) &&
        [session.cwd, ...session.workspaces].some((root) => pathBelow(root, path) !== null)
      )
        return onOpenFile(path);
    }
    return bridge().openPath(sessionId, path);
  }

  return open;
}

/**
 * Pull requests, issues, documents and other results of the session, with filters. A session
 * without the kind of the chosen filter shows all, and keeps the choice for the next one.
 */
export function Artifacts({
  artifacts,
  session,
  onOpenFile,
  onOpenThreads,
  focus = null,
  onFocused,
  asked = null,
  visible = true,
  other,
}: {
  artifacts: Artifact[];
  other?: OtherRequested | undefined;
  session?: Session;
  onOpenFile?: ((path: string) => void) | undefined;
  onOpenThreads: (prUrl: string) => void;
  /** An artifact to show and focus, such as one that a phase links to. */
  focus?: ArtifactFocus | null;
  /** Called once the focus moved, so that a list that mounts later does not move it again. */
  onFocused?: () => void;
  /** The artifacts that the agent asks the owner to look at. They never take the focus. */
  asked?: ArtifactRequest | null;
  /** False while the list is mounted in a part of the window that does not show. */
  visible?: boolean;
}) {
  const open = useArtifactOpener(visible, session, onOpenFile);
  const [filter, setFilter] = useState<ArtifactFilter>(readFilter);
  const choose = (next: ArtifactFilter) => {
    setFilter(next);
    localStorage.setItem(FILTER, next);
  };
  const filters = availableFilters(artifacts);
  const active = filters.includes(filter) ? filter : 'all';
  const shown = filterArtifacts(artifacts, active);
  // A filter that hides the artifact gives way for this view, and stays the stored choice.
  const [handled, setHandled] = useState<number | null>(null);
  if (focus && focus.nonce !== handled) {
    setHandled(focus.nonce);
    if (!shown.some((artifact) => artifact.id === focus.id)) setFilter('all');
  }
  const [handledRequest, setHandledRequest] = useState<number | null>(null);
  const { opened, markOpened } = useOpenedArtifacts(asked);
  if (asked && asked.id !== handledRequest) {
    setHandledRequest(asked.id);
    if (asked.artifactIds.some((id) => !shown.some((artifact) => artifact.id === id)))
      setFilter('all');
  }
  const list = useRef<HTMLUListElement>(null);
  const scrolled = useRef<number | null>(null);
  const firstAsked = asked?.artifactIds[0];
  useEffect(() => {
    // An element that does not show cannot scroll, so the scroll waits for the list to show.
    if (!visible || asked?.id === undefined || asked.id === scrolled.current) return;
    const item = list.current?.querySelector(`[data-artifact="${firstAsked}"]`);
    if (!item) return;
    item.scrollIntoView?.({ block: 'nearest' });
    scrolled.current = asked.id;
  }, [visible, asked?.id, firstAsked]);
  // Down and Up move between the links of the artifacts and their thread buttons.
  useArrowList(list, { items: '[data-artifact-link]' });
  useEffect(() => {
    if (!focus) return;
    const link = list.current?.querySelector<HTMLElement>(`[data-artifact="${focus.id}"] a`);
    link?.scrollIntoView?.({ block: 'nearest' });
    link?.focus();
    onFocused?.();
  }, [focus, onFocused]);

  return (
    <>
      {artifacts.length === 0 ? (
        <p className={styles.empty}>
          The pull requests, issues and documents of the session appear here.
        </p>
      ) : (
        <>
          {filters.length > 2 && (
            <ChipRow>
              {filters.map((item) => (
                <Chip key={item} pressed={item === active} onClick={() => choose(item)}>
                  {filterLabels[item]}
                </Chip>
              ))}
            </ChipRow>
          )}
          {asked && (
            <RequestNote
              asked={asked}
              other={other}
              onDismiss={() => list.current?.querySelector<HTMLElement>('a')?.focus()}
            />
          )}
          <ul ref={list} className={styles.artifacts}>
            {shown.map((artifact) => (
              <li
                key={artifact.id}
                className={styles.artifact}
                data-artifact={artifact.id}
                data-asked={asked?.artifactIds.includes(artifact.id) || undefined}
              >
                <span className={styles.kind}>{kindLabel[artifact.kind]}</span>
                <div className={styles.artifactMain}>
                  <a
                    href={artifact.url ?? '#'}
                    data-artifact-link
                    onClick={(event) => {
                      event.preventDefault();
                      void open(artifact, event, () => markOpened(artifact.id));
                    }}
                    onAuxClick={(event) => {
                      if (event.button === 1 && artifact.url) markOpened(artifact.id);
                    }}
                  >
                    {artifact.title}
                  </a>
                  {asked && opened.includes(artifact.id) && (
                    <>
                      {' '}
                      <Badge>Opened</Badge>
                    </>
                  )}
                  {artifact.savedCopy && <span className={styles.muted}> · saved copy</span>}
                  <ReviewBadges pr={artifact.pr} url={artifact.url} onOpenThreads={onOpenThreads} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
