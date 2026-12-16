// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Transcriber, type Recognizer, type Segmenter } from './transcriber.ts';

/** A recognizer whose decodes wait until the test ends them, one by one. */
function fakeRecognizer() {
  const calls: {
    samples: Float32Array;
    finish: (text: string) => void;
    fail: (error: Error) => void;
  }[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const recognizer: Recognizer = {
    decode: (samples) =>
      new Promise<string>((resolve, reject) => {
        inFlight++;
        mostInFlight = Math.max(mostInFlight, inFlight);
        const done = () => inFlight--;
        calls.push({
          samples,
          finish: (text) => {
            done();
            resolve(text);
          },
          fail: (error) => {
            done();
            reject(error);
          },
        });
      }),
  };
  return {
    recognizer,
    calls,
    mostInFlight: () => mostInFlight,
    /** Ends the oldest decode that waits, and lets the transcriber go on. */
    async finish(text: string) {
      await flushPromises();
      const call = calls.find((entry) => !('ended' in entry));
      if (!call) throw new Error('no decode waits');
      Object.assign(call, { ended: true });
      call.finish(text);
      await flushPromises();
    },
  };
}

const flushPromises = () => new Promise((resolve) => setImmediate(resolve));

/** A segmenter that closes a piece when the test says so. */
function fakeSegmenter() {
  let open: number[] = [];
  let closeNext = false;
  const segmenter: Segmenter = {
    accept(samples) {
      open.push(...samples);
      if (!closeNext) return [];
      closeNext = false;
      const piece = Float32Array.from(open);
      open = [];
      return [piece];
    },
    open: () => Float32Array.from(open),
    flush() {
      if (open.length === 0) return [];
      const piece = Float32Array.from(open);
      open = [];
      return [piece];
    },
    reset: () => (open = []),
  };
  return { segmenter, closeOnNextAccept: () => (closeNext = true) };
}

const samples = (count: number, value = 0.1) => new Float32Array(count).fill(value);

function setup() {
  const recognizer = fakeRecognizer();
  const segmenter = fakeSegmenter();
  let time = 0;
  const onPartial = vi.fn();
  const transcriber = new Transcriber({
    recognizer: recognizer.recognizer,
    segmenter: segmenter.segmenter,
    now: () => time,
    onPartial,
  });
  return {
    ...recognizer,
    ...segmenter,
    transcriber,
    onPartial,
    advance: (ms: number) => (time += ms),
  };
}

describe('Transcriber', () => {
  it('starts no partial decode before 1000 ms', () => {
    const t = setup();
    t.advance(999);
    t.transcriber.push(samples(16000));
    expect(t.calls).toHaveLength(0);
    t.advance(1);
    t.transcriber.push(samples(1));
    expect(t.calls).toHaveLength(1);
  });

  it('starts no partial decode with fewer than 8000 new samples', () => {
    const t = setup();
    t.advance(1000);
    t.transcriber.push(samples(7999));
    expect(t.calls).toHaveLength(0);
    t.transcriber.push(samples(1));
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.samples).toHaveLength(8000);
  });

  it('waits 1000 ms and 8000 new samples after the start of the last partial decode', async () => {
    const t = setup();
    t.advance(1000);
    t.transcriber.push(samples(8000));
    await t.finish('hel');
    t.advance(1000);
    t.transcriber.push(samples(7999));
    expect(t.calls).toHaveLength(1);
    t.advance(-1);
    t.transcriber.push(samples(1));
    expect(t.calls).toHaveLength(1);
    t.advance(1);
    t.transcriber.push(samples(1));
    expect(t.calls).toHaveLength(2);
  });

  it('reports the text of a partial decode', async () => {
    const t = setup();
    t.advance(1000);
    t.transcriber.push(samples(8000));
    await t.finish('hel');
    expect(t.onPartial).toHaveBeenLastCalledWith('hel');
  });

  it('never runs more than one decode at a time under a burst of audio', async () => {
    const t = setup();
    for (let index = 0; index < 50; index++) {
      t.advance(500);
      if (index % 7 === 0) t.closeOnNextAccept();
      t.transcriber.push(samples(4000));
      if (index % 3 === 0 && t.calls.some((call) => !('ended' in call))) await t.finish('x');
    }
    expect(t.mostInFlight()).toBe(1);
  });

  it('decodes a closed piece once and keeps its text in later partials', async () => {
    const t = setup();
    t.closeOnNextAccept();
    t.transcriber.push(samples(4000));
    expect(t.calls).toHaveLength(1);
    await t.finish('hello');
    expect(t.onPartial).toHaveBeenLastCalledWith('hello');
    t.advance(1000);
    t.transcriber.push(samples(8000));
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]?.samples).toHaveLength(8000);
    await t.finish('wor');
    expect(t.onPartial).toHaveBeenLastCalledWith('hello wor');
  });

  it('decodes a piece that closes during a decode after that decode ends', async () => {
    const t = setup();
    t.advance(1000);
    t.transcriber.push(samples(8000));
    t.closeOnNextAccept();
    t.transcriber.push(samples(100));
    expect(t.calls).toHaveLength(1);
    await t.finish('hel');
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]?.samples).toHaveLength(8100);
    await t.finish('hello');
    expect(t.onPartial).toHaveBeenLastCalledWith('hello');
    expect(t.onPartial).not.toHaveBeenCalledWith('hel');
  });

  it('waits for a running decode at stop, then decodes the rest and joins the texts', async () => {
    const t = setup();
    t.closeOnNextAccept();
    t.transcriber.push(samples(100));
    t.closeOnNextAccept();
    t.transcriber.push(samples(100));
    t.transcriber.push(samples(100));
    const final = t.transcriber.stop();
    expect(t.calls).toHaveLength(1);
    await t.finish('hello');
    await t.finish('');
    await t.finish('world');
    expect(t.calls).toHaveLength(3);
    await expect(final).resolves.toBe('hello world');
  });

  it('trims the final text', async () => {
    const t = setup();
    t.transcriber.push(samples(100));
    const final = t.transcriber.stop();
    await t.finish('  hello. ');
    await expect(final).resolves.toBe('hello.');
  });

  it('gives an empty final text when nothing was said', async () => {
    const t = setup();
    await expect(t.transcriber.stop()).resolves.toBe('');
    expect(t.calls).toHaveLength(0);
  });

  it('reports no partial text after stop', async () => {
    const t = setup();
    t.advance(1000);
    t.transcriber.push(samples(8000));
    const final = t.transcriber.stop();
    await t.finish('hel');
    await t.finish('hello');
    await final;
    t.transcriber.push(samples(16000));
    await flushPromises();
    expect(t.onPartial).not.toHaveBeenCalled();
    expect(t.calls).toHaveLength(2);
  });

  it('rejects stop with the error of a failed decode', async () => {
    const t = setup();
    t.closeOnNextAccept();
    t.transcriber.push(samples(100));
    t.calls[0]?.fail(new Error('broken model'));
    await flushPromises();
    t.transcriber.push(samples(16000));
    expect(t.calls).toHaveLength(1);
    await expect(t.transcriber.stop()).rejects.toThrow('broken model');
  });
});
