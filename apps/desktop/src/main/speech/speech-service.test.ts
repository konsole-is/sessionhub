// @vitest-environment node
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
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
    channel: () => ({ worker: 'worker-port', page: 'page-port' }),
  });
  const child = () => {
    const last = children.at(-1);
    if (!last) throw new Error('no speech process');
    return last;
  };
  return { service, children, child, downloads, ensureModel };
}

/** The speech process ends its last run. */
function end(t: ReturnType<typeof setup>) {
  const run = t.child().sent('run').at(-1)?.[0];
  t.child().reply({ type: 'ended', id: run.id });
}

/** Opens a run for the sender, with a model that is on disk. */
async function open(t: ReturnType<typeof setup>, sender: SpeechSender, loaded = true) {
  const started = t.service.start(sender, 'moonshine-base');
  await settle();
  t.downloads.at(-1)?.done.resolve('/data/speech-models/moonshine-base');
  await settle();
  if (loaded) t.child().reply({ type: 'loaded' });
  await started;
}

describe('SpeechService start', () => {
  it('downloads the model, loads it, and gives the page the port of the run', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base');
    await settle();
    expect(t.downloads[0]?.options).toMatchObject({ userData: '/data', model: 'moonshine-base' });
    t.downloads[0]?.options.onProgress?.(10, 100);
    expect(page.send).toHaveBeenCalledWith(channels.speechEvent, {
      type: 'downloading',
      model: 'moonshine-base',
      received: 10,
      total: 100,
    });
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
    expect(t.child().sent('run')).toEqual([]);
    t.child().reply({ type: 'loaded' });
    await expect(started).resolves.toBeUndefined();
    expect(t.child().sent('run')).toEqual([
      [{ type: 'run', id: expect.any(Number) }, ['worker-port']],
    ]);
    expect(page.postMessage).toHaveBeenCalledWith(channels.speechPort, null, ['page-port']);
  });

  it('loads a model once for runs that use it', async () => {
    const t = setup();
    const page = fakeSender(1);
    await open(t, page);
    t.service.stop();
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
    t.service.stop();
    end(t);
    const started = t.service.start(page, 'parakeet-tdt-0.6b');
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
    const started = t.service.start(page, 'moonshine-base');
    await settle();
    t.downloads[0]?.done.reject(
      new Error('The file tokens.txt of the model did not match its checksum.'),
    );
    await expect(started).rejects.toThrow('did not match its checksum');
    expect(page.send).toHaveBeenCalledWith(channels.speechEvent, {
      type: 'error',
      reason: 'download',
      message: 'The file tokens.txt of the model did not match its checksum.',
    });
    expect(t.children).toHaveLength(0);
  });

  it('rejects with an engine error when the model does not load', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base');
    await settle();
    t.downloads[0]?.done.resolve('/dir');
    await settle();
    t.child().reply({ type: 'error', message: 'bad model' });
    await expect(started).rejects.toThrow('bad model');
    expect(page.send).toHaveBeenCalledWith(channels.speechEvent, {
      type: 'error',
      reason: 'engine',
      message: 'bad model',
    });
  });

  it('refuses a start from another window while a run is open', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    await expect(t.service.start(fakeSender(2), 'moonshine-base')).rejects.toThrow(
      'Speech to text is busy in another window.',
    );
  });

  it('refuses a start from another window while a start waits', async () => {
    const t = setup();
    void t.service.start(fakeSender(1), 'moonshine-base').catch(() => {});
    await expect(t.service.start(fakeSender(2), 'moonshine-base')).rejects.toThrow(
      'Speech to text is busy in another window.',
    );
  });

  it('takes a start from another window after the run ended', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    t.service.stop();
    end(t);
    await open(t, fakeSender(2), false);
  });
  it('waits for the load of another model before it loads its own', async () => {
    const t = setup();
    const first = t.service.start(fakeSender(1), 'moonshine-base');
    await settle();
    t.downloads[0]?.done.resolve('/data/speech-models/moonshine-base');
    await settle();
    t.service.cancel();
    await expect(first).rejects.toThrow('cancelled');
    const second = t.service.start(fakeSender(1), 'parakeet-tdt-0.6b');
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
    const { seen, done } = order(page, t.service.start(page, 'moonshine-base'));
    await settle();
    t.downloads[0]?.done.reject(new Error('offline'));
    await done;
    expect(seen).toEqual(['error', 'rejected']);
  });

  it('sends the error event of a failed load before it rejects', async () => {
    const t = setup();
    const page = fakeSender(1);
    const { seen, done } = order(page, t.service.start(page, 'moonshine-base'));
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
    const { seen, done } = order(page, t.service.start(page, 'moonshine-base'));
    await settle();
    t.downloads[0]?.done.resolve('/dir');
    await settle();
    t.child().emit('exit', 1);
    await done;
    expect(seen).toEqual(['error', 'rejected']);
    expect(page.send).toHaveBeenCalledWith(channels.speechEvent, {
      type: 'error',
      reason: 'engine',
      message: 'The speech process stopped.',
    });
  });

  it('sends no event when it refuses a start for another window', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    const other = fakeSender(2);
    await expect(t.service.start(other, 'moonshine-base')).rejects.toThrow('busy');
    expect(other.send).not.toHaveBeenCalled();
  });
});

describe('SpeechService cancel', () => {
  it('rejects a start that waits for the download, and opens no run after it', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base');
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
    const started = t.service.start(fakeSender(1), 'moonshine-base');
    await settle();
    t.service.cancel();
    await expect(started).rejects.toThrow();
    expect(t.downloads[0]?.options.signal?.aborted ?? false).toBe(false);
  });

  it('rejects a start that waits for the model to load', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base');
    await settle();
    t.downloads[0]?.done.resolve('/dir');
    await settle();
    t.service.cancel();
    await expect(started).rejects.toThrow('cancelled');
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
    const first = t.service.start(page, 'moonshine-base');
    await settle();
    t.service.cancel();
    await expect(first).rejects.toThrow('cancelled');
    const second = t.service.start(page, 'moonshine-base');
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

describe('SpeechService stop', () => {
  it('asks the speech process for the final text of the open run', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    t.service.stop();
    expect(t.child().sent('stop')).toHaveLength(1);
  });

  it('keeps the run busy until the speech process ends it', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    t.service.stop();
    await expect(t.service.start(fakeSender(2), 'moonshine-base')).rejects.toThrow('busy');
  });

  it('cancels a start that waits', async () => {
    const t = setup();
    const started = t.service.start(fakeSender(1), 'moonshine-base');
    await settle();
    t.service.stop();
    await expect(started).rejects.toThrow('cancelled');
  });
  it('keeps the next run busy when a cancelled run ends late', async () => {
    const t = setup();
    await open(t, fakeSender(1));
    const late = t.child().sent('run').at(-1)?.[0];
    t.service.stop();
    t.service.cancel();
    await open(t, fakeSender(2), false);
    t.child().reply({ type: 'ended', id: late.id });
    await expect(t.service.start(fakeSender(3), 'moonshine-base')).rejects.toThrow('busy');
  });
});

describe('SpeechService when the speech process stops', () => {
  it('tells the page of an open run, and forks a fresh process on the next start', async () => {
    const t = setup();
    const page = fakeSender(1);
    await open(t, page);
    t.child().emit('exit', 1);
    expect(page.send).toHaveBeenCalledWith(channels.speechEvent, {
      type: 'error',
      reason: 'engine',
      message: 'The speech process stopped.',
    });
    await open(t, page);
    expect(t.children).toHaveLength(2);
    expect(t.children[1]?.sent('load')).toHaveLength(1);
  });

  it('rejects a start that waits for the model to load', async () => {
    const t = setup();
    const page = fakeSender(1);
    const started = t.service.start(page, 'moonshine-base');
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
    t.service.stop();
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
