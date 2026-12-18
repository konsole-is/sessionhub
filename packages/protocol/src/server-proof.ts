import { createHmac, randomBytes } from 'node:crypto';
import type { Socket } from 'node:net';

const CHALLENGE = /^[0-9a-f]{32}$/;

/** More characters than a challenge or an answer has. */
const MAX_LINE = 100;

function answerTo(challenge: string, key: string): string {
  return createHmac('sha256', key).update(challenge).digest('hex');
}

/**
 * The first line that arrives on the socket. The other side waits for an answer after it,
 * so a line with more behind it rejects.
 */
function firstLine(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    const done = () => {
      socket.off('data', onData);
      socket.off('close', onClose);
    };
    const onClose = () => {
      done();
      reject(new Error('the connection closed before the daemon proved itself'));
    };
    const onData = (chunk: Buffer | string) => {
      text += chunk.toString();
      const end = text.indexOf('\n');
      if (end === -1 && text.length <= MAX_LINE) return;
      done();
      if (end !== -1 && end === text.length - 1) resolve(text.slice(0, end));
      else reject(new Error('expected one line'));
    };
    socket.on('data', onData);
    socket.on('close', onClose);
  });
}

/**
 * Rejects when the server on the other side of the socket does not know `key`. The server
 * answers with answerChallenge, and nothing else goes over the socket before this resolves.
 */
export async function requireProof(socket: Socket, key: string): Promise<void> {
  const challenge = randomBytes(16).toString('hex');
  const answer = firstLine(socket);
  socket.write(`${challenge}\n`);
  if ((await answer) !== answerTo(challenge, key))
    throw new Error('another program took the named pipe of the daemon');
}

/** Proves to the client on the other side, which calls requireProof, that this side knows `key`. */
export async function answerChallenge(socket: Socket, key: string): Promise<void> {
  const challenge = await firstLine(socket);
  if (!CHALLENGE.test(challenge)) throw new Error('not a challenge');
  socket.write(`${answerTo(challenge, key)}\n`);
}
