import { readFile, rm, writeFile } from 'node:fs/promises';
import { pipeWire as realPipeWire, type PipeWire, type PipeWireObject } from './pipewire.ts';

/** A sound that an app plays now. */
interface Stream {
  id: number;
  /** PipeWire gives the id of a stream that ended to a new one, but never its serial. */
  serial: number;
  softMute: boolean;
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
  /** The volumes that each stream had when it was muted, by serial. */
  private readonly muted = new Map<number, string>();
  private cookie = 0;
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
    await this.work;
    if (this.disposed || this.owner !== owner) return;
    this.watching ??= this.watch();
    await this.watching.ready;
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
      let record: MutedRecord;
      try {
        record = JSON.parse(await readFile(this.file, 'utf8')) as MutedRecord;
      } catch {
        return;
      }
      const objects = await this.pipeWire.dump();
      if (cookieOf(objects) === record.cookie) {
        const left = streamsOf(objects).filter(({ serial }) => record.serials.includes(serial));
        await Promise.all(left.map((stream) => this.unmuteStream(stream)));
      }
      await rm(this.file, { force: true });
    });
  }

  private watch() {
    const ready = Promise.withResolvers<void>();
    const timer = setTimeout(ready.resolve, MUTE_MS);
    const done = () => {
      clearTimeout(timer);
      ready.resolve();
    };
    const stop = this.pipeWire.watch(
      (objects) => {
        const mute = async () => {
          // The unmute can run while these objects wait in the queue.
          if (this.watching === watching) await this.muteStreams(objects);
        };
        void this.queue(mute).then(done);
      },
      () => {
        if (this.watching === watching) this.watching = null;
        done();
      },
    );
    const watching = {
      ready: ready.promise,
      stop: () => {
        stop();
        done();
      },
    };
    return watching;
  }

  private async muteStreams(objects: PipeWireObject[]): Promise<void> {
    this.cookie = cookieOf(objects) ?? this.cookie;
    const streams = streamsOf(objects).filter(({ serial, softMute, volumes }) => {
      const known = this.muted.get(serial);
      // A change of the volume ends a soft mute, but PipeWire still reports it as on. It sets
      // the volume of each new stream just after the stream starts.
      return !softMute || (known !== undefined && known !== String(volumes));
    });
    if (streams.length === 0) return;
    const before = this.muted.size;
    for (const { serial, volumes } of streams) this.muted.set(serial, String(volumes));
    // The file comes before the mute, so a crash between the two leaves nothing muted.
    if (this.muted.size > before) {
      const record: MutedRecord = { cookie: this.cookie, serials: [...this.muted.keys()] };
      await writeFile(this.file, JSON.stringify(record));
    }
    // PipeWire's session manager saves an ordinary mute for the app, so a stream that ends
    // during the dictation would leave the app muted the next time that it plays.
    await Promise.all(streams.map(({ id }) => this.pipeWire.setProps(id, '{ softMute: true }')));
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
      const streams = streamsOf(await this.pipeWire.dump());
      const ours = streams.filter(({ serial }) => this.muted.has(serial));
      await Promise.all(ours.map((stream) => this.unmuteStream(stream)));
    } catch (error) {
      if (tries > 1 && this.owner === null && !this.disposed) this.restoreLater(tries - 1);
      throw error;
    }
    this.muted.clear();
    await rm(this.file, { force: true });
  }

  private async unmuteStream({ id, volumes }: Stream): Promise<void> {
    if (volumes.length === 0) return this.pipeWire.setProps(id, '{ softMute: false }');
    const list = `[ ${volumes.join(', ')} ]`;
    // After a soft mute, PipeWire plays at the soft volumes, which are 100% unless they are set.
    // Setting the channel volumes makes it use those again.
    await this.pipeWire.setProps(id, `{ softMute: false, softVolumes: ${list} }`);
    await this.pipeWire.setProps(id, `{ channelVolumes: ${list} }`);
  }

  private queue(work: () => Promise<void>): Promise<void> {
    this.work = this.work.then(work).catch((error: unknown) => {
      console.warn('Cannot change the sound of other apps:', (error as Error).message);
    });
    return this.work;
  }
}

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
      volumes: params.find((each) => each.channelVolumes)?.channelVolumes ?? [],
    };
  });
}
