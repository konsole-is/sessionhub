// @vitest-environment node
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OtherAudio } from './other-audio.ts';
import type { PipeWire, PipeWireObject } from './pipewire.ts';

interface Props {
  softMute: boolean;
  softVolumes: number[];
  channelVolumes: number[];
}

/**
 * Streams as PipeWire plays them: a change of the soft values replaces the channel volumes, and
 * a change of the channel volumes ends a soft mute while `softMute` stays true.
 */
class FakePipeWire implements PipeWire {
  private readonly nodes = new Map<
    number,
    { serial: number; mediaClass: string; soft: boolean; props: Props }
  >();
  /** What to call with each change, and what to call when the watch ends. */
  private readonly watchers = new Map<(objects: PipeWireObject[]) => void, () => void>();
  private serials = 100;
  cookie = 42;
  /** What the tools do: answer, fail, or never answer. */
  mode: 'works' | 'fails' | 'hangs' = 'works';
  readonly dump = vi.fn(async () => {
    await this.answer();
    return this.objects();
  });

  add(
    id: number,
    volume: number,
    mediaClass = 'Stream/Output/Audio',
    channelVolumes = [volume, volume],
  ) {
    const props = { softMute: false, softVolumes: [1, 1], channelVolumes };
    this.nodes.set(id, { serial: this.serials++, mediaClass, soft: false, props });
    this.report(id);
  }

  remove(id: number) {
    this.nodes.delete(id);
    for (const watcher of this.watchers.keys()) watcher([{ id, info: null }]);
  }

  /** Ends every watch, as the crash of the app that watches does. */
  crash() {
    this.watchers.clear();
  }

  /** Ends every watch, as a stop of PipeWire does. */
  endWatches() {
    const ends = [...this.watchers.values()];
    this.watchers.clear();
    for (const end of ends) end();
  }

  /** How loud the owner hears a stream, from 0 to 1. */
  loudness(id: number): number {
    const { soft, props } = this.nodes.get(id)!;
    if (!soft) return props.channelVolumes[0]!;
    return props.softMute ? 0 : props.softVolumes[0]!;
  }

  change(id: number, change: Partial<Props>) {
    const node = this.nodes.get(id);
    if (!node) return;
    node.props = { ...node.props, ...change };
    node.soft = 'softMute' in change || 'softVolumes' in change;
    this.report(id);
  }

  watch(onObjects: (objects: PipeWireObject[]) => void, onEnd: () => void) {
    if (this.mode === 'fails') queueMicrotask(onEnd);
    if (this.mode === 'works') queueMicrotask(() => onObjects(this.objects()));
    this.watchers.set(onObjects, onEnd);
    return () => void this.watchers.delete(onObjects);
  }

  async setProps(id: number, props: string) {
    await this.answer();
    this.change(id, JSON.parse(props.replace(/(\w+):/g, '"$1":')) as Partial<Props>);
  }

  private async answer() {
    if (this.mode === 'fails') throw new Error('no answer');
    if (this.mode === 'hangs') await new Promise(() => {});
  }

  private report(id: number) {
    const [object] = this.objects().filter((each) => each.id === id);
    for (const watcher of this.watchers.keys()) watcher([object!]);
  }

  private objects(): PipeWireObject[] {
    return [
      { id: 0, info: { cookie: this.cookie } },
      ...[...this.nodes].map(([id, { mediaClass, serial, props }]) => ({
        id,
        info: {
          props: { 'media.class': mediaClass, 'object.serial': serial },
          params: { Props: [props, {}] },
        },
      })),
    ];
  }
}

const WINDOW = 7;

describe('OtherAudio', () => {
  let folder: string;
  let file: string;
  let pipeWire: FakePipeWire;
  let audio: OtherAudio;
  const loudness = (...ids: number[]) => ids.map((id) => pipeWire.loudness(id));
  /** Ends the dictation and waits until the sound is back. */
  const finish = async () => {
    audio.unmute(WINDOW);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(audio.active).toBe(false));
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    folder = mkdtempSync(join(tmpdir(), 'muted-'));
    file = join(folder, 'muted-audio.json');
    pipeWire = new FakePipeWire();
    pipeWire.add(10, 0.3);
    pipeWire.add(11, 0.8);
    audio = new OtherAudio(file, pipeWire);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(folder, { recursive: true, force: true });
  });

  it('silences each app, and a second after the end gives each its own volume back', async () => {
    await audio.mute(WINDOW);
    expect(loudness(10, 11)).toEqual([0, 0]);
    audio.unmute(WINDOW);
    await vi.advanceTimersByTimeAsync(900);
    expect(loudness(10, 11)).toEqual([0, 0]);
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() => expect(loudness(10, 11)).toEqual([0.3, 0.8]));
  });

  it('leaves microphones and speakers alone', async () => {
    pipeWire.add(12, 0.5, 'Audio/Sink');
    pipeWire.add(13, 0.5, 'Stream/Input/Audio');
    await audio.mute(WINDOW);
    expect(loudness(12, 13)).toEqual([0.5, 0.5]);
  });

  it('silences an app that starts to play during the dictation, without a wait', async () => {
    await audio.mute(WINDOW);
    pipeWire.add(12, 0.6);
    await vi.waitFor(() => expect(loudness(12)).toEqual([0]));
    await finish();
    expect(loudness(12)).toEqual([0.6]);
  });

  it('keeps an app silent that changes its volume, and gives it the new volume at the end', async () => {
    await audio.mute(WINDOW);
    pipeWire.change(10, { channelVolumes: [0.5, 0.5] });
    await vi.waitFor(() => expect(loudness(10)).toEqual([0]));
    await finish();
    expect(loudness(10)).toEqual([0.5]);
  });

  it('keeps an app silent that sets the same volume again, more than once', async () => {
    await audio.mute(WINDOW);
    for (let times = 0; times < 3; times++) {
      pipeWire.change(10, { channelVolumes: [0.3, 0.3] });
      expect(loudness(10)).toEqual([0.3]);
      await vi.waitFor(() => expect(loudness(10)).toEqual([0]));
    }
    await finish();
    expect(loudness(10)).toEqual([0.3]);
  });

  it('mutes each app once while nothing else changes', async () => {
    const setProps = vi.spyOn(pipeWire, 'setProps');
    await audio.mute(WINDOW);
    await vi.advanceTimersByTimeAsync(5000);
    expect(setProps).toHaveBeenCalledTimes(2);
  });

  it('silences a new app that gets its volume after it appears', async () => {
    await audio.mute(WINDOW);
    pipeWire.add(12, 0.6, undefined, []);
    pipeWire.change(12, { channelVolumes: [0.6, 0.6] });
    pipeWire.change(12, { channelVolumes: [0.6, 0.6] });
    await vi.waitFor(() => expect(loudness(12)).toEqual([0]));
    await finish();
    expect(loudness(12)).toEqual([0.6]);
  });

  it('silences new apps again after PipeWire started again during the dictation', async () => {
    await audio.mute(WINDOW);
    pipeWire.mode = 'fails';
    pipeWire.endWatches();
    await vi.advanceTimersByTimeAsync(3000);
    pipeWire.cookie = 43;
    pipeWire.mode = 'works';
    pipeWire.add(12, 0.6);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(loudness(12)).toEqual([0]));
    await finish();
    expect(loudness(12)).toEqual([0.6]);
  });

  it('does not watch again when the dictation ended first', async () => {
    await audio.mute(WINDOW);
    const watch = vi.spyOn(pipeWire, 'watch');
    pipeWire.endWatches();
    await finish();
    await vi.advanceTimersByTimeAsync(5000);
    expect(watch).not.toHaveBeenCalled();
    expect(loudness(10, 11)).toEqual([0.3, 0.8]);
  });

  it('stops muting new sounds after the end', async () => {
    await audio.mute(WINDOW);
    await finish();
    pipeWire.add(12, 0.6);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(loudness(12)).toEqual([0.6]);
  });

  it('stays silent when the next dictation starts before the sound is back', async () => {
    await audio.mute(WINDOW);
    audio.unmute(WINDOW);
    await vi.advanceTimersByTimeAsync(500);
    await audio.mute(WINDOW);
    await vi.advanceTimersByTimeAsync(5000);
    expect(loudness(10)).toEqual([0]);
    await finish();
    expect(loudness(10)).toEqual([0.3]);
  });

  it('is silent when the next dictation starts while the sound comes back', async () => {
    await audio.mute(WINDOW);
    audio.unmute(WINDOW);
    vi.advanceTimersByTime(1000);
    await audio.mute(WINDOW);
    expect(loudness(10, 11)).toEqual([0, 0]);
    await finish();
    expect(loudness(10, 11)).toEqual([0.3, 0.8]);
  });

  it('does not touch a stream that something else soft muted', async () => {
    pipeWire.change(11, { softMute: true });
    await audio.mute(WINDOW);
    await finish();
    expect(loudness(10, 11)).toEqual([0.3, 0]);
  });

  it('brings the rest back when an app ended and its id went to a new stream', async () => {
    await audio.mute(WINDOW);
    pipeWire.remove(11);
    await finish();
    pipeWire.add(11, 0.9);
    expect(loudness(10, 11)).toEqual([0.3, 0.9]);
  });

  it('leaves the volume of a stream that gets the id of another one during the unmute', async () => {
    await audio.mute(WINDOW);
    const setProps = pipeWire.setProps.bind(pipeWire);
    vi.spyOn(pipeWire, 'setProps').mockImplementationOnce(async (id, props) => {
      await setProps(id, props);
      pipeWire.remove(id);
      pipeWire.add(id, 0.9);
    });
    await finish();
    expect(loudness(10, 11)).toEqual([0.9, 0.8]);
  });

  it('ignores the end of a window that did not mute', async () => {
    await audio.mute(WINDOW);
    audio.unmute(8);
    await vi.advanceTimersByTimeAsync(5000);
    expect(loudness(10)).toEqual([0]);
  });

  it('tries again when PipeWire does not answer at the end', async () => {
    await audio.mute(WINDOW);
    pipeWire.mode = 'fails';
    audio.unmute(WINDOW);
    await vi.advanceTimersByTimeAsync(2000);
    pipeWire.mode = 'works';
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(loudness(10)).toEqual([0.3]));
  });

  it('brings the sound back at once when the app quits, and mutes nothing after that', async () => {
    await audio.mute(WINDOW);
    expect(audio.active).toBe(true);
    await audio.dispose();
    await audio.mute(WINDOW);
    expect(loudness(10)).toEqual([0.3]);
    expect(audio.active).toBe(false);
  });

  it('lets the app quit when PipeWire fails, and the next start brings the sound back', async () => {
    await audio.mute(WINDOW);
    pipeWire.mode = 'fails';
    await audio.dispose();
    expect(audio.active).toBe(false);
    pipeWire.mode = 'works';
    await new OtherAudio(file, pipeWire).recover();
    expect(loudness(10, 11)).toEqual([0.3, 0.8]);
  });

  it('brings back at startup only what it muted itself before a crash', async () => {
    pipeWire.add(12, 0.5);
    pipeWire.change(12, { softMute: true });
    await audio.mute(WINDOW);
    pipeWire.crash();
    await new OtherAudio(file, pipeWire).recover();
    expect(loudness(10, 11, 12)).toEqual([0.3, 0.8, 0]);
    expect(existsSync(file)).toBe(false);
  });

  it('tries again at startup when PipeWire does not answer', async () => {
    await audio.mute(WINDOW);
    pipeWire.crash();
    audio = new OtherAudio(file, pipeWire);
    pipeWire.mode = 'fails';
    await audio.recover();
    pipeWire.mode = 'works';
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(loudness(10, 11)).toEqual([0.3, 0.8]));
  });

  it('brings back after the next dictation what it could not bring back at startup', async () => {
    await audio.mute(WINDOW);
    pipeWire.crash();
    audio = new OtherAudio(file, pipeWire);
    pipeWire.mode = 'fails';
    await audio.recover();
    await vi.advanceTimersByTimeAsync(10_000);
    pipeWire.mode = 'works';
    pipeWire.add(12, 0.6);
    await audio.mute(WINDOW);
    expect(loudness(10, 11, 12)).toEqual([0, 0, 0]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ serials: [100, 101, 102] });
    await finish();
    expect(loudness(10, 11, 12)).toEqual([0.3, 0.8, 0.6]);
  });

  it('waits for a slow unmute before the next mute, also when another unmute failed', async () => {
    await audio.mute(WINDOW);
    const slow = Promise.withResolvers<void>();
    const setProps = vi.spyOn(pipeWire, 'setProps');
    setProps.mockRejectedValueOnce(new Error('no answer')).mockReturnValueOnce(slow.promise);
    audio.unmute(WINDOW);
    await vi.advanceTimersByTimeAsync(1000);
    expect(setProps).toHaveBeenCalledTimes(2);
    const started = vi.fn();
    const next = audio.mute(WINDOW).then(started);
    await vi.advanceTimersByTimeAsync(100);
    expect(started).not.toHaveBeenCalled();
    slow.resolve();
    await next;
    expect(loudness(10, 11)).toEqual([0, 0]);
    await finish();
    expect(loudness(10, 11)).toEqual([0.3, 0.8]);
  });

  it('lets the dictation start after a second when the unmute before it hangs', async () => {
    await audio.mute(WINDOW);
    const stuck = Promise.withResolvers<void>();
    vi.spyOn(pipeWire, 'setProps').mockReturnValueOnce(stuck.promise);
    audio.unmute(WINDOW);
    await vi.advanceTimersByTimeAsync(1000);
    const started = vi.fn();
    void audio.mute(WINDOW).then(started);
    await vi.advanceTimersByTimeAsync(900);
    expect(started).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(started).toHaveBeenCalled();
    stuck.reject(new Error('timed out'));
    await vi.waitFor(() => expect(loudness(10, 11)).toEqual([0, 0]));
    await finish();
    expect(loudness(10, 11)).toEqual([0.3, 0.8]);
  });

  it('leaves the streams alone at startup when PipeWire started again after the crash', async () => {
    await audio.mute(WINDOW);
    pipeWire.crash();
    pipeWire.cookie = 43;
    await new OtherAudio(file, pipeWire).recover();
    expect(loudness(10)).toEqual([0]);
    expect(existsSync(file)).toBe(false);
  });

  it('unmutes nothing at the end when PipeWire started again during the dictation', async () => {
    await audio.mute(WINDOW);
    // The new run gave the serials of the muted streams to streams that something else muted.
    pipeWire.cookie = 43;
    await finish();
    expect(loudness(10, 11)).toEqual([0, 0]);
    await vi.waitFor(() => expect(existsSync(file)).toBe(false));
  });

  it('mutes no app that it cannot record, and tries again at the next change', async () => {
    mkdirSync(`${file}.partial`);
    await audio.mute(WINDOW);
    expect(loudness(10, 11)).toEqual([0.3, 0.8]);
    rmdirSync(`${file}.partial`);
    pipeWire.change(10, { channelVolumes: [0.3, 0.3] });
    await vi.waitFor(() => expect(loudness(10)).toEqual([0]));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ cookie: 42, serials: [100] });
  });

  it('keeps the last whole record when the save of the next one fails', async () => {
    await audio.mute(WINDOW);
    mkdirSync(`${file}.partial`);
    pipeWire.add(12, 0.6);
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ cookie: 42, serials: [100, 101] });
  });

  it('does not ask PipeWire for anything at a normal startup', async () => {
    await audio.mute(WINDOW);
    await finish();
    pipeWire.dump.mockClear();
    await audio.recover();
    expect(pipeWire.dump).not.toHaveBeenCalled();
  });

  it('ignores a broken record at startup', async () => {
    for (const broken of ['{', '{}', 'null']) {
      writeFileSync(file, broken);
      await audio.recover();
      expect(audio.active).toBe(false);
    }
  });

  it('lets the dictation start on a system without PipeWire', async () => {
    pipeWire.mode = 'fails';
    await audio.mute(WINDOW);
    expect(audio.active).toBe(false);
  });

  it('lets the dictation start after a second when PipeWire does not answer', async () => {
    pipeWire.mode = 'hangs';
    const started = vi.fn();
    void audio.mute(WINDOW).then(started);
    await vi.advanceTimersByTimeAsync(999);
    expect(started).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toHaveBeenCalled();
  });
});
