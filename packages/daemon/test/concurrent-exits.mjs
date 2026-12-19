import { clearTimeout, setTimeout } from 'node:timers';
import { spawn } from 'node-pty';

for (let batch = 1; batch <= 2000; batch++) {
  const shells = Array.from({ length: 10 }, () => spawn('cmd.exe', ['/d', '/q']));
  let ready = 0;
  await Promise.all(
    shells.map(
      (shell) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Terminal did not exit')), 30000);
          const first = shell.onData(() => {
            first.dispose();
            if (++ready === shells.length)
              for (const terminal of shells) terminal.write('exit 0\r');
          });
          shell.onExit(({ exitCode }) => {
            clearTimeout(timer);
            if (ready === shells.length && exitCode === 0) resolve();
            else reject(new Error(`cmd.exe exited with ${exitCode} after ${ready} shells started`));
          });
        }),
    ),
  );
  if (batch % 100 === 0) console.log(`${batch * 10} terminals closed`);
}
