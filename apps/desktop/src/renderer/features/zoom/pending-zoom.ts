import type { Config } from '@sessionhub/protocol';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { keys } from '../../api/queries.ts';

/** Saves a zoom, in percent. It never rejects. */
type SaveZoom = (zoom: number) => Promise<unknown>;

/**
 * The zoom that the owner asked for and that is not saved yet. The buttons in Settings and the
 * keys share it, so each step starts from the last one.
 */
class PendingZoom {
  private zoom: number | null = null;
  /** The saved zoom that the first step started from. */
  private base: number | undefined;
  private save: SaveZoom = async () => {};
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving = false;
  private readonly listeners = new Set<() => void>();
  private readonly client: QueryClient;

  constructor(client: QueryClient) {
    this.client = client;
  }

  /** The zoom that waits, in percent, or null. */
  readonly get = (): number | null => this.zoom;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /**
   * Saves `zoom` after `pause` milliseconds. It replaces a zoom that still waits. When another
   * window saves a zoom in the meantime, that one stays and `zoom` is dropped.
   */
  ask(zoom: number, save: SaveZoom, pause = 0): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.save = save;
    if (this.zoom === null) this.base = this.saved();
    this.set(zoom);
    if (pause === 0) return void this.run();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.run();
    }, pause);
  }

  private saved(): number | undefined {
    return this.client.getQueryData<Config>(keys.config)?.zoom;
  }

  private set(zoom: number | null): void {
    this.zoom = zoom;
    for (const listener of this.listeners) listener();
  }

  private async run(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    // A key that is held repeats faster than a save ends, so the next save skips to the last zoom.
    while (this.zoom !== null && this.timer === undefined) {
      const { zoom } = this;
      if (this.saved() !== this.base) {
        this.set(null);
        break;
      }
      if (zoom !== this.base) await this.save(zoom);
      this.base = this.saved();
      if (this.zoom === zoom) this.set(null);
    }
    this.saving = false;
  }
}

const pending = new WeakMap<QueryClient, PendingZoom>();

/** The pending zoom of this window. It outlives the component that asked for it. */
export function usePendingZoom(): PendingZoom {
  const client = useQueryClient();
  let zoom = pending.get(client);
  if (!zoom) pending.set(client, (zoom = new PendingZoom(client)));
  useSyncExternalStore(zoom.subscribe, zoom.get);
  return zoom;
}
