import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentInboxAddress } from '@sessionhub/protocol';
import { readRegularFile } from '../fs/regular-file.ts';
import type { AgentInbox, OpenInbox } from './agent-inbox.ts';

/** How long the socket of a Claude Code session can take to connect, or to take a message. */
const SOCKET_MS = 2000;

const MAX_SETTINGS_BYTES = 1024 * 1024;

/**
 * The permission modes in which Claude Code can hold a message from another process until
 * the owner approves it in a dialog. Plan mode holds it when the session can also bypass
 * permissions, which a hook does not tell.
 */
const HOLDING_MODES = new Set(['bypassPermissions', 'plan']);

/** True when a Claude Code session in the permission mode `mode` delivers messages at once. */
export function deliversIn(mode: string): boolean {
  return !HOLDING_MODES.has(mode);
}

/** True when the user settings in `configDir` let messages from other processes in. */
export function settingsAccept(configDir = join(homedir(), '.claude')): boolean {
  const file = readRegularFile(join(configDir, 'settings.json'), MAX_SETTINGS_BYTES, {
    followSymlinks: true,
  });
  if (!file) return true;
  try {
    const inbound = (JSON.parse(file.bytes.toString('utf8')) as Record<string, unknown> | null)
      ?.crossSessionInbound;
    return inbound === undefined || inbound === 'accept';
  } catch {
    return true;
  }
}

/**
 * The message socket of a Claude Code session. Claude reads a message between two tool
 * calls, and an idle session starts a turn with it. Claude Code does not document the form
 * of a message line.
 */
export class ClaudeInbox implements AgentInbox {
  private readonly address: AgentInboxAddress;
  private readonly configDir: string;

  constructor(address: AgentInboxAddress, configDir: string | null) {
    this.address = address;
    this.configDir = configDir ?? join(homedir(), '.claude');
  }

  async open(): Promise<OpenInbox | null> {
    if (!settingsAccept(this.configDir)) return null;
    const socket = await connected(this.address.address);
    if (!socket) return null;
    return {
      send: (text) => this.send(socket, text),
      close: () => socket.destroy(),
    };
  }

  private send(socket: Socket, text: string): Promise<boolean> {
    const { token } = this.address;
    const lines = [
      ...(token ? [{ type: 'auth', token }] : []),
      { type: 'user', message: { role: 'user', content: text } },
    ];
    return new Promise((resolve, reject) => {
      const finish = (sent: boolean) => {
        clearTimeout(timer);
        socket.destroy();
        if (sent) resolve(true);
        else reject(new Error('Claude inbox delivery is uncertain'));
      };
      let written = false;
      // A busy Claude Code still reads what the system took for it, so it must not go twice.
      const timer = setTimeout(() => finish(written), SOCKET_MS);
      socket.once('finish', () => (written = true));
      socket.once('error', () => finish(false));
      // Claude Code closes its side once it has read everything.
      socket.once('close', () => finish(written));
      socket.resume();
      socket.end(lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
    });
  }
}

function connected(path: string): Promise<Socket | null> {
  return new Promise((resolve) => {
    const socket = connect(path);
    const fail = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(null);
    };
    const timer = setTimeout(fail, SOCKET_MS);
    socket.once('error', fail);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.off('error', fail);
      // An error before `send` listens must not crash the daemon.
      socket.on('error', () => {});
      resolve(socket);
    });
  });
}
