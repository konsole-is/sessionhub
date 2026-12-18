import { mkdirSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';
import { answerChallenge, type Paths } from '../packages/protocol/src/node.ts';

/**
 * A server where clients look for the daemon of `paths`. It gives each connection to
 * `serve`, on a named pipe after the proof that a client asks for.
 */
export async function listenAsDaemon(
  { socket, socketKey }: Paths,
  serve: (connection: Socket) => void,
): Promise<Server> {
  if (socketKey === null) mkdirSync(dirname(socket), { recursive: true });
  const server = createServer((connection) => {
    if (socketKey === null) return serve(connection);
    // A client that goes away early ends the proof, and only that client.
    connection.on('error', () => {});
    answerChallenge(connection, socketKey).then(
      () => serve(connection),
      () => {},
    );
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  return server;
}
