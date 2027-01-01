import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { pipeWire as realPipeWire, type PipeWire, type PipeWireObject } from './pipewire.ts';

/** A sound that an app plays now. */
interface Stream {
  id: number;
  /** PipeWire gives the id of a stream that ended to a new one, but never its serial. */
  serial: number;
  softMute: boolean;
  softVolumes: number[];
  /** The volume of each channel that the app or the owner set. */
  volumes: number[];
}

/** What the file holds while streams are muted. The serials count within one run of PipeWire. */
interface MutedRecord {
  cookie: number;
  serials: number[];
}

/** A headset needs about this long to go back from call mode to music. */
const RESTORE_MS = 1000;
const RESTORE_TRIES = 5;
const WATCH_AGAIN_MS = 1000;
/** The longest time that a dictation waits for the mute. */
const MUTE_MS = 1000;

/**
 * Silences the sound of every app while a window dictates. It needs Linux with PipeWire. Without
 * it, nothing is muted, and no promise of it rejects.
 */
export class OtherAudio {
  private readonly file: string;
  private readonly pipeWire: PipeWire;
  private owner: number | null = null;
  /**
   * The last mute of each stream, by serial. `mark` is its number, and `seen` says whether
   * PipeWire reported it.
   */
  private readonly muted = new Map<number, { mark: number; seen: boolean }>();
  private marks = 0;
  /** The run of PipeWire that the serials of `muted` belong to. */
  private cookie?: number;
  private watching: { ready: Promise<void>; stop: () => void } | null = null;
  private restoring?: NodeJS.Timeout;
  private disposed = false;
  /** The mutes and unmutes run one after the other. */
  private work: Promise<void> = Promise.resolve();

  /** `file` keeps what is muted, for `recover` after a crash. */
  constructor(file: string, pipeWire = realPipeWire) {
    this.file = file;
    this.pipeWire = pipeWire;
  }

  /** Whether an app can still be muted, so `dispose` must run before the process ends. */
  get active(): boolean {
    return !this.disposed && (this.watching !== null || this.muted.size > 0);
  }

  /**
   * Mutes what plays now, and what starts to play until `unmute`. `owner` is a window id.
   * Resolves once what plays now is silent, or after a second if PipeWire does not answer.
   */
  async mute(owner: number): Promise<void> {
    this.owner = owner;
    clearTimeout(this.restoring);
    const silent = this.work.then(() => {
      if (this.disposed || this.owner !== owner) return;
      this.watching ??= this.watch();
      return this.watching.ready;
    });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, MUTE_MS)));
    await Promise.race([silent, late]);
    clearTimeout(timer);
  }

  /**
   * Brings the sound back after a second, unless a `mute` comes first. Call it once the
   * microphone is closed. Does nothing when `owner` is not the window that muted last.
   */
  unmute(owner: number): void {
    if (this.owner !== owner || this.disposed) return;
    this.owner = null;
    this.restoreLater(RESTORE_TRIES);
  }

  /** Brings the sound back at once, for the end of the app. Nothing is muted after it. */
  async dispose(): Promise<void> {
    this.owner = null;
    this.disposed = true;
    clearTimeout(this.restoring);
    await this.queue(() => this.restore(1));
  }

  /** Unmutes what an app that crashed during a dictation left muted. Call it once, at startup. */
  recover(): Promise<void> {
    return this.queue(async () => {
      try {
        const record = JSON.parse(await readFile(this.file, 'utf8')) as MutedRecord;
        for (const serial of record.serials) this.muted.set(serial, { mark: 0, seen: true });
        this.cookie = record.cookie;
      } catch {
        return;
      }
      await this.restore(RESTORE_TRIES);
    });
  }

  private watch(): { ready: Promise<void>; stop: () => void } {
    const ready = Promise.withResolvers<void>();
    const stop = this.pipeWire.watch(
      (objects) => {
        const mute = async () => {
          // The unmute can run while these objects wait in the queue.
          if (this.watching === watching) await this.muteStreams(objects);
        };
        void this.queue(mute).then(ready.resolve);
      },
      () => {
        ready.resolve();
        if (this.watching !== watching) return;
        this.watching = null;
        // PipeWire can start again during the dictation.
        setTimeout(() => {
          if (this.owner !== null && !this.disposed) this.watching ??= this.watch();
        }, WATCH_AGAIN_MS);
      },
    );
    const watching = {
      ready: ready.promise,
      stop: () => {
        stop();
        ready.resolve();
      },
    };
    return watching;
  }

  private async muteStreams(objects: PipeWireObject[]): Promise<void> {
    const cookie = cookieOf(objects);
    if (cookie !== undefined && cookie !== this.cookie) {
      this.cookie = cookie;
      this.muted.clear();
    }
    const streams = streamsOf(objects).filter((stream) => this.needsMute(stream));
    const added = streams.filter(({ serial }) => !this.muted.has(serial));
    // The record comes before the mute, so a crash between the two leaves nothing muted.
    if (added.length > 0)
      await this.save([...this.muted.keys(), ...added.map(({ serial }) => serial)]);
    await allDone(streams.map((stream) => this.muteStream(stream)));
  }

  /**
   * A write of the volume ends a soft mute, but PipeWire still reports the mute as on. So each
   * report of a muted stream after the one of the mute itself asks for a new mute.
   */
  private needsMute({ serial, softMute, softVolumes, volumes }: Stream): boolean {
    // A stream gets its volumes before it plays.
    if (volumes.length === 0) return false;
    const last = this.muted.get(serial);
    if (!last) return !softMute;
    if (last.seen) return true;
    last.seen = softMute && softVolumes[0] !== undefined && markOf(softVolumes[0]) === last.mark;
    return false;
  }

  private async muteStream({ id, serial, volumes }: Stream): Promise<void> {
    const mute = { mark: ++this.marks, seen: false };
    this.muted.set(serial, mute);
    // The soft volumes carry the mark. They make no sound while the soft mute is on.
    const marked = volumes.map(() => mute.mark * MARK_STEP).join(', ');
    try {
      // PipeWire's session manager saves an ordinary mute for the app, so a stream that ends
      // during the dictation would leave the app muted the next time that it plays.
      await this.pipeWire.setProps(id, `{ softMute: true, softVolumes: [ ${marked} ] }`);
    } catch (error) {
      mute.seen = true;
      throw error;
    }
  }

  private async save(serials: number[]): Promise<void> {
    const record: MutedRecord = { cookie: this.cookie ?? 0, serials };
    const partial = `${this.file}.partial`;
    await writeFile(partial, JSON.stringify(record));
    await rename(partial, this.file);
  }

  private restoreLater(tries: number): void {
    clearTimeout(this.restoring);
    this.restoring = setTimeout(() => void this.queue(() => this.restore(tries)), RESTORE_MS);
  }

  private async restore(tries: number): Promise<void> {
    // A dictation that started while this waited in the queue keeps the sound off.
    if (this.owner !== null) return;
    this.watching?.stop();
    this.watching = null;
    if (this.muted.size === 0) return;
    try {
      const objects = await this.pipeWire.dump();
      if (cookieOf(objects) === this.cookie) {
        const ours = streamsOf(objects).filter(({ serial }) => this.muted.has(serial));
        await allDone(ours.map((stream) => this.unmuteStream(stream)));
      }
    } catch (error) {
      if (tries > 1 && this.owner === null && !this.disposed) this.restoreLater(tries - 1);
      throw error;
    }
    this.muted.clear();
    await rm(this.file, { force: true });
  }

  private async unmuteStream({ id, volumes }: Stream): Promise<void> {
    const list = `[ ${volumes.join(', ')} ]`;
    // After a soft mute, PipeWire plays at the soft volumes. One write sets everything, because
    // a new stream can get the id of this one before a second write.
    await this.pipeWire.setProps(
      id,
      `{ softMute: false, softVolumes: ${list}, channelVolumes: ${list} }`,
    );
  }

  private queue(work: () => Promise<void>): Promise<void> {
    this.work = this.work.then(work).catch((error: unknown) => {
      console.warn('Cannot change the sound of other apps:', (error as Error).message);
    });
    return this.work;
  }
}

/** Waits until each of `work` ended, and then rejects if one of them failed. */
async function allDone(work: Promise<void>[]): Promise<void> {
  await Promise.allSettled(work);
  await Promise.all(work);
}

/** PipeWire prints a volume with six decimals. */
const MARK_STEP = 0.0001;
const markOf = (volume: number) => Math.round(volume / MARK_STEP);

const cookieOf = (objects: PipeWireObject[]) =>
  objects.find(({ info }) => info?.cookie !== undefined)?.info?.cookie;

function streamsOf(objects: PipeWireObject[]): Stream[] {
  return objects.flatMap(({ id, info }) => {
    if (info?.props?.['media.class'] !== 'Stream/Output/Audio') return [];
    const params = info.params?.Props ?? [];
    return {
      id,
      serial: Number(info.props['object.serial']),
      softMute: params.some((each) => each.softMute === true),
      softVolumes: params.find((each) => each.softVolumes)?.softVolumes ?? [],
      volumes: params.find((each) => each.channelVolumes)?.channelVolumes ?? [],
    };
  });
}
