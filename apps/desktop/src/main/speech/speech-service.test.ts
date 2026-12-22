// @vitest-environment node
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channels } from '../../shared/bridge.ts';
import type { EnsureModelOptions } from './download.ts';
import { SpeechService, type SpeechChild, type SpeechSender } from './speech-service.ts';

class FakeChild extends EventEmitter implements SpeechChild {
  readonly postMessage = vi.fn();
  readonly kill = vi.fn(() => true);

  sent(type: string) {
    return this.postMessage.mock.calls.filter(([message]) => message.type === type);
  }

  reply(message: unknown) {
    this.emit('message', message);
  }
}

function fakeSender(id: number) {
  return {
    id,
    send: vi.fn<SpeechSender['send']>(),
    postMessage: vi.fn<SpeechSender['postMessage']>(),
    isDestroyed: () => false,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const children: FakeChild[] = [];
  const ports: { close: ReturnType<typeof vi.fn<() => void>> }[] = [];
  const downloads: { options: EnsureModelOptions; done: ReturnType<typeof deferred<string>> }[] =
    [];
  const ensureModel = vi.fn((options: EnsureModelOptions) => {
    const done = deferred<string>();
    downloads.push({ options, done });
    return done.promise;
  });
  const service = new SpeechService({
    userData: '/data',
    punctuation: '/app/punctuation',
    fork: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    ensureModel,
    channel: () => {
      const worker = { close: vi.fn<() => void>() };
      ports.push(worker);
      return { worker, page: 'page-port' };
    },
  });
  const child = () => {
    const last = children.at(-1);
    if (!last) throw new Error('no speech process');
    return last;
  };
  return { service, children, child, downloads, ensureModel, ports };
}

/** The speech process ends its last run. */
function end(t: ReturnType<typeof setup>) {
  const run = t.child().sent('run').at(-1)?.[0];
  t.child().reply({ type: 'ended', id: run.id });
}

/** Opens a run for the sender, with a model that is on disk. */
async function open(t: ReturnType<typeof setup>, sender: SpeechSender, loaded = true) {
  const started = t.service.start(sender, 'moonshine-base', 1);
  await settle();
  t.downloads.at(-1)?.done.resolve('/data/speech-models/moonshine-base');
  await settle();
  if (loaded) t.child().reply({ type: 'loaded' });
  await started;
}

describe('SpeechService start', () => {
  it('gives the page its port after download and the worker its port after loading', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base', 1);
    await settle();
    expect(t.downloads[0]?.options).toMatchObject({ userData: '/data', model: 'moonshine-base' });
    t.downloads[0]?.options.onProgress?.(10, 100);
    expect(page.send).toHaveBeenCalledWith(
      channels.speechEvent,
      {
        type: 'downloading',
        model: 'moonshine-base',
        received: 10,
        total: 100,
      },
      1,
    );
    expect(page.postMessage).not.toHaveBeenCalled();
    t.downloads[0]?.done.resolve('/data/speech-models/moonshine-base');
    await settle();
    expect(t.child().sent('load')).toEqual([
      [
        {
          type: 'load',
          dir: '/data/speech-models/moonshine-base',
          model: 'moonshine-base',
          punctuation: '/app/punctuation',
        },
      ],
    ]);
    expect(page.postMessage).toHaveBeenCalledWith(channels.speechPort, 1, ['page-port']);
    expect(t.child().sent('run')).toEqual([]);
    t.child().reply({ type: 'loaded' });
    await expect(started).resolves.toBeUndefined();
    expect(t.child().sent('run')).toEqual([
      [{ type: 'run', id: expect.any(Number) }, [t.ports[0]]],
    ]);
    expect(page.postMessage).toHaveBeenCalledTimes(1);
  });

  it('loads a model once for runs that use it', async () => {
    const t = setup();
    const page = fakeSender(1);
    await open(t, page);
    end(t);
    await open(t, page, false);
    expect(t.children).toHaveLength(1);
    expect(t.child().sent('load')).toHaveLength(1);
    expect(t.child().sent('run')).toHaveLength(2);
  });

  it('loads again when the model changes', async () => {
    const t = setup();
    const page = fakeSender(1);
    await open(t, page);
    end(t);
    const started = t.service.start(page, 'parakeet-tdt-0.6b', 1);
    await settle();
    t.downloads.at(-1)?.done.resolve('/data/speech-models/parakeet-tdt-0.6b');
    await settle();
    expect(t.child().sent('load').at(-1)?.[0]).toMatchObject({ model: 'parakeet-tdt-0.6b' });
    t.child().reply({ type: 'loaded' });
    await started;
  });

  it('rejects with the reason of a failed download, and tells the page', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base', 1);
    await settle();
    t.downloads[0]?.done.reject(
      new Error('The file tokens.txt of the model did not match its checksum.'),
    );
    await expect(started).rejects.toThrow('did not match its checksum');
    expect(page.send).toHaveBeenCalledWith(
      channels.speechEvent,
      {
        type: 'error',
        reason: 'download',
        message: 'The file tokens.txt of the model did not match its checksum.',
      },
      1,
    );
    expect(t.children).toHaveLength(0);
  });

  it('rejects with an engine error when the model does not load', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base', 1);
    await settle();
    t.downloads[0]?.done.resolve('/dir');
    await settle();
    t.child().reply({ type: 'error', message: 'bad model' });
    await expect(started).rejects.toThrow('bad model');
    expect(t.ports[0]?.close).toHaveBeenCalledTimes(1);
    expect(page.send).toHaveBeenCalledWith(
      channels.speechEvent,
      {
        type: 'error',
        reason: 'engine',
        message: 'bad model',
      },
      1,
    );
  });

  it('refuses a start from another window while a run is open', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    await expect(t.service.start(fakeSender(2), 'moonshine-base', 1)).rejects.toThrow(
      'Speech to text is busy in another window.',
    );
  });

  it('refuses a start from another window while a start waits', async () => {
    const t = setup();
    void t.service.start(fakeSender(1), 'moonshine-base', 1).catch(() => {});
    await expect(t.service.start(fakeSender(2), 'moonshine-base', 1)).rejects.toThrow(
      'Speech to text is busy in another window.',
    );
  });

  it('takes a start from another window after the run ended', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    end(t);
    await open(t, fakeSender(2), false);
  });
  it('waits for the load of another model before it loads its own', async () => {
    const t = setup();
    const first = t.service.start(fakeSender(1), 'moonshine-base', 1);
    await settle();
    t.downloads[0]?.done.resolve('/data/speech-models/moonshine-base');
    await settle();
    t.service.cancel();
    await expect(first).rejects.toThrow('cancelled');
    const second = t.service.start(fakeSender(1), 'parakeet-tdt-0.6b', 1);
    await settle();
    t.downloads[1]?.done.resolve('/data/speech-models/parakeet-tdt-0.6b');
    await settle();
    expect(t.child().sent('load')).toHaveLength(1);
    t.child().reply({ type: 'loaded' });
    await settle();
    expect(t.child().sent('load').at(-1)?.[0]).toMatchObject({ model: 'parakeet-tdt-0.6b' });
    expect(t.child().sent('run')).toEqual([]);
    t.child().reply({ type: 'loaded' });
    await second;
    expect(t.child().sent('run')).toHaveLength(1);
  });
});

describe('SpeechService errors during start', () => {
  /** The order in which the page got an error event and the start rejected. */
  function order(page: ReturnType<typeof fakeSender>, started: Promise<void>) {
    const seen: string[] = [];
    page.send.mockImplementation((_channel, event) => seen.push((event as { type: string }).type));
    const done = started.catch(() => seen.push('rejected'));
    return { seen, done };
  }

  it('sends the error event of a failed download before it rejects', async () => {
    const t = setup();
    const page = fakeSender(1);
    const { seen, done } = order(page, t.service.start(page, 'moonshine-base', 1));
    await settle();
    t.downloads[0]?.done.reject(new Error('offline'));
    await done;
    expect(seen).toEqual(['error', 'rejected']);
  });

  it('sends the error event of a failed load before it rejects', async () => {
    const t = setup();
    const page = fakeSender(1);
    const { seen, done } = order(page, t.service.start(page, 'moonshine-base', 1));
    await settle();
    t.downloads[0]?.done.resolve('/dir');
    await settle();
    t.child().reply({ type: 'error', message: 'bad model' });
    await done;
    expect(seen).toEqual(['error', 'rejected']);
  });

  it('sends the error event of a crash during the load before it rejects', async () => {
    const t = setup();
    const page = fakeSender(1);
    const { seen, done } = order(page, t.service.start(page, 'moonshine-base', 1));
    await settle();
    t.downloads[0]?.done.resolve('/dir');
    await settle();
    t.child().emit('exit', 1);
    await done;
    expect(seen).toEqual(['error', 'rejected']);
    expect(page.send).toHaveBeenCalledWith(
      channels.speechEvent,
      {
        type: 'error',
        reason: 'engine',
        message: 'The speech process stopped.',
      },
      1,
    );
  });

  it('sends no event when it refuses a start for another window', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    const other = fakeSender(2);
    await expect(t.service.start(other, 'moonshine-base', 1)).rejects.toThrow('busy');
    expect(other.send).not.toHaveBeenCalled();
  });
});

describe('SpeechService cancel', () => {
  it('rejects a start that waits for the download, and opens no run after it', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base', 1);
    await settle();
    t.service.cancel();
    await expect(started).rejects.toThrow('cancelled');
    t.downloads[0]?.options.onProgress?.(50, 100);
    t.downloads[0]?.done.resolve('/dir');
    await settle();
    expect(page.send).not.toHaveBeenCalled();
    expect(t.children.flatMap((child) => child.sent('run'))).toEqual([]);
    expect(page.postMessage).not.toHaveBeenCalled();
  });

  it('does not stop the download of a start that it rejects', async () => {
    const t = setup();
    const started = t.service.start(fakeSender(1), 'moonshine-base', 1);
    await settle();
    t.service.cancel();
    await expect(started).rejects.toThrow();
    expect(t.downloads[0]?.options.signal?.aborted ?? false).toBe(false);
  });

  it('rejects a start that waits for the model to load', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base', 1);
    await settle();
    t.downloads[0]?.done.resolve('/dir');
    await settle();
    t.service.cancel();
    await expect(started).rejects.toThrow('cancelled');
    expect(t.ports[0]?.close).toHaveBeenCalledTimes(1);
    t.child().reply({ type: 'loaded' });
    await settle();
    expect(t.child().sent('run')).toEqual([]);
  });

  it('drops an open run in the speech process', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    t.service.cancel();
    expect(t.child().sent('cancel')).toHaveLength(1);
    await open(t, fakeSender(2), false);
  });

  it('does nothing when no run is open and no start waits', () => {
    const t = setup();
    expect(() => t.service.cancel()).not.toThrow();
    expect(t.children).toHaveLength(0);
  });

  it('lets the next start use the download that a cancelled start began', async () => {
    const t = setup();
    const page = fakeSender(1);
    const first = t.service.start(page, 'moonshine-base', 1);
    await settle();
    t.service.cancel();
    await expect(first).rejects.toThrow('cancelled');
    const second = t.service.start(page, 'moonshine-base', 1);
    await settle();
    t.downloads[0]?.done.resolve('/data/speech-models/moonshine-base');
    t.downloads[1]?.done.resolve('/data/speech-models/moonshine-base');
    await settle();
    t.child().reply({ type: 'loaded' });
    await expect(second).resolves.toBeUndefined();
    expect(t.downloads[0]?.options.signal?.aborted ?? false).toBe(false);
    expect(t.child().sent('run')).toHaveLength(1);
  });
});

describe('SpeechService ownership', () => {
  it('keeps the run busy until the speech process ends it', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    await expect(t.service.start(fakeSender(2), 'moonshine-base', 1)).rejects.toThrow('busy');
  });

  it('keeps the next run busy when a cancelled run ends late', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    const late = t.child().sent('run').at(-1)?.[0];
    t.service.cancel();
    await open(t, fakeSender(2), false);
    t.child().reply({ type: 'ended', id: late.id });
    await expect(t.service.start(fakeSender(3), 'moonshine-base', 1)).rejects.toThrow('busy');
  });
});

describe('SpeechService idle time', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());

  it('retires after five idle minutes and can start before the old process exits', async () => {
    const t = setup();
    const page = fakeSender(1);
    await open(t, page);
    const first = t.child();
    end(t);
    vi.advanceTimersByTime(299_999);
    expect(first.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(first.kill).toHaveBeenCalledTimes(1);
    const next = t.service.start(page, 'moonshine-base', 1);
    t.downloads.at(-1)!.done.resolve('/dir');
    await settle();
    expect(t.children).toHaveLength(2);
    first.emit('exit', 0);
    t.child().reply({ type: 'loaded' });
    await next;
    expect(t.child().sent('run')).toHaveLength(1);
    expect(page.send).not.toHaveBeenCalled();
  });

  it('keeps a reused worker alive through recording and transcription, then restarts the timer', async () => {
    const t = setup();
    const page = fakeSender(1);
    await open(t, page);
    end(t);
    vi.advanceTimersByTime(299_999);
    await open(t, page, false);
    vi.advanceTimersByTime(600_000);
    expect(t.child().kill).not.toHaveBeenCalled();
    end(t);
    vi.advanceTimersByTime(300_000);
    expect(t.child().kill).toHaveBeenCalledTimes(1);
  });

  it('retires after cancelling a load', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base', 1);
    t.downloads[0]!.done.resolve('/dir');
    await settle();
    t.service.forgetSender(page.id);
    await expect(started).rejects.toThrow('cancelled');
    t.child().reply({ type: 'loaded' });
    vi.advanceTimersByTime(300_000);
    expect(t.child().kill).toHaveBeenCalledTimes(1);
    await open(t, page);
    expect(t.children).toHaveLength(2);
  });

  it('can release the previous model while another model downloads', async () => {
    const t = setup();
    const page = fakeSender(1);
    await open(t, page);
    end(t);
    const next = t.service.start(page, 'parakeet-tdt-0.6b', 2);
    vi.advanceTimersByTime(300_000);
    expect(t.child().kill).toHaveBeenCalledTimes(1);
    t.downloads.at(-1)!.done.resolve('/dir');
    await settle();
    expect(t.children).toHaveLength(2);
    t.child().reply({ type: 'loaded' });
    await next;
  });

  it('discards queued audio if the model stalls, then tries a fresh worker', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base', 3);
    t.downloads[0]!.done.resolve('/dir');
    await settle();
    vi.advanceTimersByTime(60_000);
    expect(t.child().kill).toHaveBeenCalledTimes(1);
    await expect(started).rejects.toThrow('stopped');
    expect(page.send).toHaveBeenCalledWith(
      channels.speechEvent,
      expect.objectContaining({ reason: 'engine' }),
      3,
    );
    expect(t.ports[0]?.close).toHaveBeenCalledTimes(1);
    await open(t, page);
    expect(t.children).toHaveLength(2);
  });

  it('reports an exit immediately after the model loads instead of leaving capture open', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base', 1);
    t.downloads[0]!.done.resolve('/dir');
    await settle();
    t.child().reply({ type: 'loaded' });
    t.child().emit('exit', 1);
    const rejected = expect(started).rejects.toThrow('stopped');
    await settle();
    expect(t.ports[0]?.close).toHaveBeenCalledTimes(1);
    await rejected;
  });

  it('retires a failed load and lets the next recording retry', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base', 1);
    t.downloads[0]!.done.resolve('/dir');
    await settle();
    t.child().reply({ type: 'error', message: 'bad model' });
    await expect(started).rejects.toThrow('bad model');
    vi.advanceTimersByTime(300_000);
    expect(t.child().kill).toHaveBeenCalledTimes(1);
    await open(t, page);
    expect(t.children).toHaveLength(2);
  });

  it('does not restart a queued load when the window closes', async () => {
    const t = setup();
    const page = fakeSender(1);
    const first = t.service.start(page, 'moonshine-base', 1);
    t.downloads[0]!.done.resolve('/dir');
    await settle();
    const next = t.service.start(page, 'parakeet-tdt-0.6b', 1);
    t.downloads[1]!.done.resolve('/dir');
    await expect(first).rejects.toThrow('cancelled');
    t.service.dispose();
    await expect(next).rejects.toThrow('cancelled');
    t.child().emit('exit', 0);
    await settle();
    vi.advanceTimersByTime(300_000);
    expect(t.children).toHaveLength(1);
    expect(t.child().kill).toHaveBeenCalledTimes(1);
  });
});

describe('SpeechService when the speech process stops', () => {
  it('tells the page of an open run, and forks a fresh process on the next start', async () => {
    const t = setup();
    const page = fakeSender(1);
    await open(t, page);
    t.child().emit('exit', 1);
    expect(page.send).toHaveBeenCalledWith(
      channels.speechEvent,
      {
        type: 'error',
        reason: 'engine',
        message: 'The speech process stopped.',
      },
      1,
    );
    await open(t, page);
    expect(t.children).toHaveLength(2);
    expect(t.children[1]?.sent('load')).toHaveLength(1);
  });

  it('rejects a start that waits for the model to load', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base', 1);
    await settle();
    t.downloads[0]?.done.resolve('/dir');
    await settle();
    t.child().emit('exit', 1);
    await expect(started).rejects.toThrow('The speech process stopped.');
  });

  it('tells no page when no run is open', async () => {
    const t = setup();
    const page = fakeSender(1);
    await open(t, page);
    end(t);
    t.child().emit('exit', 0);
    expect(page.send).not.toHaveBeenCalled();
  });
});

describe('SpeechService forgetSender', () => {
  it('drops the run of a window that closed', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    t.service.forgetSender(1);
    expect(t.child().sent('cancel')).toHaveLength(1);
    await open(t, fakeSender(2), false);
  });

  it('leaves the run of another window alone', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    t.service.forgetSender(2);
    expect(t.child().sent('cancel')).toHaveLength(0);
  });
});
