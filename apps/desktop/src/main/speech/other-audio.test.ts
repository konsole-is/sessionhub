// @vitest-environment node
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  private readonly watchers = new Set<(objects: PipeWireObject[]) => void>();
  private serials = 100;
  cookie = 42;
  /** What the tools do: answer, fail, or never answer. */
  mode: 'works' | 'fails' | 'hangs' = 'works';
  readonly dump = vi.fn(async () => {
    await this.answer();
    return this.objects();
  });

  add(id: number, volume: number, mediaClass = 'Stream/Output/Audio') {
    const props = { softMute: false, softVolumes: [1, 1], channelVolumes: [volume, volume] };
    this.nodes.set(id, { serial: this.serials++, mediaClass, soft: false, props });
    this.report(id);
  }

  remove(id: number) {
    this.nodes.delete(id);
    for (const watcher of this.watchers) watcher([{ id, info: null }]);
  }

  /** Ends every watch, as the crash of the app that watches does. */
  crash() {
    this.watchers.clear();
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
    this.watchers.add(onObjects);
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
    for (const watcher of this.watchers) watcher([object!]);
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

  it('leaves the streams alone at startup when PipeWire started again after the crash', async () => {
    await audio.mute(WINDOW);
    pipeWire.crash();
    pipeWire.cookie = 43;
    await new OtherAudio(file, pipeWire).recover();
    expect(loudness(10)).toEqual([0]);
    expect(existsSync(file)).toBe(false);
  });

  it('does not ask PipeWire for anything at a normal startup', async () => {
    await audio.mute(WINDOW);
    await finish();
    pipeWire.dump.mockClear();
    await audio.recover();
    expect(pipeWire.dump).not.toHaveBeenCalled();
  });

  it('ignores a broken record at startup', async () => {
    writeFileSync(file, '{');
    await audio.recover();
    expect(loudness(10)).toEqual([0.3]);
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
