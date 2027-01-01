import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

/** An object of PipeWire, as `pw-dump` prints it. */
export interface PipeWireObject {
  id: number;
  /** Null when the object is gone. */
  info?: {
    /** Only on the core: a number that changes when PipeWire starts again. */
    cookie?: number;
    props?: Record<string, unknown>;
    params?: {
      Props?: { softMute?: boolean; softVolumes?: number[]; channelVolumes?: number[] }[];
    };
  } | null;
}

/** The parts of PipeWire that the mute uses. */
export interface PipeWire {
  /** Every object that exists now. Rejects without PipeWire or its tools. */
  dump(): Promise<PipeWireObject[]>;
  /**
   * Calls onObjects with every object, and then with each object that is new, changed or gone.
   * Calls onEnd when no more changes can come. Returns a function that stops both calls.
   */
  watch(onObjects: (objects: PipeWireObject[]) => void, onEnd: () => void): () => void;
  /** Changes the properties of a stream. Does nothing for a stream that is gone. */
  setProps(id: number, props: string): Promise<void>;
}

const run = promisify(execFile);
const options = { encoding: 'utf8', timeout: 1000, maxBuffer: 64 * 1024 * 1024 } as const;

export const pipeWire: PipeWire = {
  async dump() {
    return JSON.parse((await run('pw-dump', [], options)).stdout) as PipeWireObject[];
  },
  watch(onObjects, onEnd) {
    const child = spawn('pw-dump', ['--monitor', '--no-colors'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let stopped = false;
    const end = () => {
      if (stopped) return;
      stopped = true;
      child.kill();
      onEnd();
    };
    const read = listReader((list) => {
      if (!stopped) onObjects(list as PipeWireObject[]);
    });
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      try {
        read(text);
      } catch {
        end();
      }
    });
    child.on('error', end);
    child.on('close', end);
    return () => {
      stopped = true;
      child.kill();
    };
  },
  async setProps(id, props) {
    await run('pw-cli', ['set-param', String(id), 'Props', props], options);
  },
};

/**
 * Returns a function that takes the output of `pw-dump --monitor` in pieces of any size, and
 * calls onList with each complete list. That function throws when a list is not JSON.
 */
export function listReader(onList: (list: unknown[]) => void): (text: string) => void {
  let rest = '';
  return (text) => {
    rest += text;
    // Each list ends with a bracket on a line of its own, with no indent.
    for (let end = rest.indexOf('\n]\n'); end >= 0; end = rest.indexOf('\n]\n')) {
      const list = rest.slice(0, end + 2);
      rest = rest.slice(end + 3);
      onList(JSON.parse(list) as unknown[]);
    }
  };
}
