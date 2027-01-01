// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OtherAudio } from './other-audio.ts';

/** Streams as PipeWire plays them: a change of the soft values replaces the channel volumes. */
class FakePipeWire {
  private readonly nodes = new Map<
    number,
    { serial: number; mediaClass: string; soft: boolean; props: Props }
  >();
  private serials = 100;
  failing = false;

  add(id: number, volume: number, mediaClass = 'Stream/Output/Audio') {
    const props = { softMute: false, softVolumes: [1, 1], channelVolumes: [volume, volume] };
    this.nodes.set(id, { serial: this.serials++, mediaClass, soft: false, props });
  }

  remove(id: number) {
    this.nodes.delete(id);
  }

  /** How loud the owner hears a stream, from 0 to 1. */
  loudness(id: number): number {
    const { soft, props } = this.nodes.get(id)!;
    if (!soft) return props.channelVolumes[0]!;
    return props.softMute ? 0 : props.softVolumes[0]!;
  }

  readonly run = (command: string, args: string[]): string => {
    if (this.failing) throw new Error(`${command} failed`);
    if (command === 'pw-dump')
      return JSON.stringify([
        { id: 1, type: 'PipeWire:Interface:Core' },
        ...[...this.nodes].map(([id, node]) => ({
          id,
          info: {
            props: { 'media.class': node.mediaClass, 'object.serial': node.serial },
            params: { Props: [node.props, { params: [] }] },
          },
        })),
      ]);
    const [action, id, kind, text] = args;
    expect([command, action, kind]).toEqual(['pw-cli', 'set-param', 'Props']);
    const change = JSON.parse(text!.replace(/(\w+):/g, '"$1":')) as Partial<Props>;
    const node = this.nodes.get(Number(id))!;
    Object.assign(node.props, change);
    node.soft = 'softMute' in change || 'softVolumes' in change;
    return '';
  };
}

interface Props {
  softMute: boolean;
  softVolumes: number[];
  channelVolumes: number[];
}

const WINDOW = 7;

describe('OtherAudio', () => {
  let pipeWire: FakePipeWire;
  let audio: OtherAudio;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    pipeWire = new FakePipeWire();
    pipeWire.add(10, 0.3);
    pipeWire.add(11, 0.8);
    audio = new OtherAudio(pipeWire.run);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('silences each app, and a second after the end gives each its own volume back', () => {
    audio.mute(WINDOW);
    expect([pipeWire.loudness(10), pipeWire.loudness(11)]).toEqual([0, 0]);
    audio.unmute(WINDOW);
    vi.advanceTimersByTime(900);
    expect(pipeWire.loudness(10)).toBe(0);
    vi.advanceTimersByTime(100);
    expect([pipeWire.loudness(10), pipeWire.loudness(11)]).toEqual([0.3, 0.8]);
  });

  it('leaves microphones and speakers alone', () => {
    pipeWire.add(12, 0.5, 'Audio/Sink');
    pipeWire.add(13, 0.5, 'Stream/Input/Audio');
    audio.mute(WINDOW);
    expect([pipeWire.loudness(12), pipeWire.loudness(13)]).toEqual([0.5, 0.5]);
  });

  it('silences an app that starts to play during the dictation', () => {
    audio.mute(WINDOW);
    pipeWire.add(12, 0.6);
    vi.advanceTimersByTime(1000);
    expect(pipeWire.loudness(12)).toBe(0);
    audio.unmute(WINDOW);
    vi.advanceTimersByTime(1000);
    expect(pipeWire.loudness(12)).toBe(0.6);
  });

  it('stops muting new sounds after the end', () => {
    audio.mute(WINDOW);
    audio.unmute(WINDOW);
    vi.advanceTimersByTime(1000);
    pipeWire.add(12, 0.6);
    vi.advanceTimersByTime(10_000);
    expect(pipeWire.loudness(12)).toBe(0.6);
  });

  it('stays silent when the next dictation starts before the sound is back', () => {
    audio.mute(WINDOW);
    audio.unmute(WINDOW);
    vi.advanceTimersByTime(500);
    audio.mute(WINDOW);
    vi.advanceTimersByTime(5000);
    expect(pipeWire.loudness(10)).toBe(0);
    audio.unmute(WINDOW);
    vi.advanceTimersByTime(1000);
    expect(pipeWire.loudness(10)).toBe(0.3);
  });

  it('does not touch a stream that something else soft muted', () => {
    pipeWire.run('pw-cli', ['set-param', '11', 'Props', '{ softMute: true }']);
    audio.mute(WINDOW);
    audio.unmute(WINDOW);
    vi.advanceTimersByTime(1000);
    expect([pipeWire.loudness(10), pipeWire.loudness(11)]).toEqual([0.3, 0]);
  });

  it('brings the rest back when an app ended and its id went to a new stream', () => {
    audio.mute(WINDOW);
    audio.unmute(WINDOW);
    pipeWire.remove(11);
    pipeWire.add(11, 0.9);
    vi.advanceTimersByTime(1000);
    expect([pipeWire.loudness(10), pipeWire.loudness(11)]).toEqual([0.3, 0.9]);
  });

  it('ignores the end of a window that did not mute', () => {
    audio.mute(WINDOW);
    audio.unmute(8);
    vi.advanceTimersByTime(5000);
    expect(pipeWire.loudness(10)).toBe(0);
  });

  it('tries again when PipeWire does not answer at the end', () => {
    audio.mute(WINDOW);
    audio.unmute(WINDOW);
    pipeWire.failing = true;
    vi.advanceTimersByTime(2000);
    pipeWire.failing = false;
    vi.advanceTimersByTime(1000);
    expect(pipeWire.loudness(10)).toBe(0.3);
  });

  it('brings the sound back at once when the app quits', () => {
    audio.mute(WINDOW);
    audio.dispose();
    expect(pipeWire.loudness(10)).toBe(0.3);
  });

  it('brings back at startup what a crash left silent', () => {
    audio.mute(WINDOW);
    new OtherAudio(pipeWire.run).recover();
    expect([pipeWire.loudness(10), pipeWire.loudness(11)]).toEqual([0.3, 0.8]);
  });

  it('does nothing and does not throw on a system without PipeWire', () => {
    pipeWire.failing = true;
    audio.recover();
    audio.mute(WINDOW);
    audio.unmute(WINDOW);
    audio.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
