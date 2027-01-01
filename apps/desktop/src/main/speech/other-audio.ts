import { execFileSync } from 'node:child_process';

/** Runs a command and returns what it prints. Throws when the command is missing or fails. */
export type RunCommand = (command: string, args: string[]) => string;

/** A sound that an app plays now, as PipeWire lists it. */
interface Stream {
  id: number;
  /** PipeWire gives the id of a stream that ended to a new one, but never its serial. */
  serial: number;
  softMute: boolean;
  /** The volume of each channel that the app or the owner set. */
  volumes: number[];
}

interface PipeWireObject {
  id: number;
  info?: {
    props?: Record<string, unknown>;
    params?: { Props?: { softMute?: boolean; channelVolumes?: number[] }[] };
  };
}

/** A headset needs about this long to go back from call mode to music. */
const RESTORE_MS = 1000;
const RESCAN_MS = 1000;
const RESTORE_TRIES = 5;

const runCommand: RunCommand = (command, args) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    timeout: 1000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });

/**
 * Silences the sound of every app while a window dictates. It needs Linux with PipeWire. Without
 * it, nothing is muted and no method throws.
 */
export class OtherAudio {
  private readonly run: RunCommand;
  private owner: number | null = null;
  /** The serials of the streams to unmute. */
  private readonly muted = new Set<number>();
  private rescan?: NodeJS.Timeout;
  private restoring?: NodeJS.Timeout;

  constructor(run: RunCommand = runCommand) {
    this.run = run;
  }

  /** Mutes what plays now, and what starts to play until `unmute`. `owner` is a window id. */
  mute(owner: number): void {
    this.owner = owner;
    clearTimeout(this.restoring);
    this.restoring = undefined;
    if (!this.muteStreams() || this.rescan) return;
    this.rescan = setInterval(() => this.muteStreams(), RESCAN_MS);
  }

  /**
   * Brings the sound back after a second, unless a `mute` comes first. Call it once the
   * microphone is closed. Does nothing when `owner` is not the window that muted last.
   */
  unmute(owner: number): void {
    if (this.owner !== owner) return;
    this.owner = null;
    this.restoring = setTimeout(() => this.restore(RESTORE_TRIES), RESTORE_MS);
  }

  /** Brings the sound back at once. */
  dispose(): void {
    this.owner = null;
    clearTimeout(this.restoring);
    this.restore(1);
  }

  /** Unmutes what an app that crashed during a dictation left muted. Call it once, at startup. */
  recover(): void {
    try {
      for (const stream of this.streams()) if (stream.softMute) this.unmuteStream(stream);
    } catch {
      // A system without PipeWire has nothing to recover.
    }
  }

  private muteStreams(): boolean {
    try {
      for (const { id, serial, softMute } of this.streams()) {
        if (softMute) continue;
        this.muted.add(serial);
        // PipeWire's session manager saves an ordinary mute for the app, so a stream that ends
        // during the dictation would leave the app muted the next time that it plays.
        this.set(id, '{ softMute: true }');
      }
      return true;
    } catch (error) {
      console.warn('Cannot mute other audio:', (error as Error).message);
      return false;
    }
  }

  private restore(tries: number): void {
    clearInterval(this.rescan);
    this.rescan = undefined;
    this.restoring = undefined;
    if (this.muted.size === 0) return;
    try {
      for (const stream of this.streams())
        if (this.muted.has(stream.serial)) this.unmuteStream(stream);
      this.muted.clear();
    } catch (error) {
      console.warn('Cannot unmute other audio:', (error as Error).message);
      if (tries > 1) this.restoring = setTimeout(() => this.restore(tries - 1), RESTORE_MS);
    }
  }

  private unmuteStream({ id, volumes }: Stream): void {
    if (volumes.length === 0) return this.set(id, '{ softMute: false }');
    const list = `[ ${volumes.join(', ')} ]`;
    // After a soft mute, PipeWire plays at the soft volumes, which are 100% unless they are set.
    // Setting the channel volumes makes it use those again.
    this.set(id, `{ softMute: false, softVolumes: ${list} }`);
    this.set(id, `{ channelVolumes: ${list} }`);
  }

  private set(id: number, props: string): void {
    this.run('pw-cli', ['set-param', String(id), 'Props', props]);
  }

  private streams(): Stream[] {
    const objects = JSON.parse(this.run('pw-dump', [])) as PipeWireObject[];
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
}
