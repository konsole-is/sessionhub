process.stdin.setRawMode(true);
process.stdin.on('data', (data) => {
  for (const key of data.toString()) {
    if (key === '+') process.stdout.write('\x1b[?1049h\x1b[2J\x1b[Heditor\x1b[4;1Hdraft>\x1b[6n');
    else if (key === '-') process.stdout.write('\x1b[?1049l');
    // Print replies as short lines so they survive a narrower terminal.
    else process.stdout.write(key === '\x1b' ? '\r\nESC' : key);
  }
});

// Windows can answer the cursor query in the console. Unix passes all three queries to xterm.
const colorAndStatus = process.platform === 'win32' ? '' : '\x1b]11;?\x07\x1b[5n';
process.stdout.write('\x1b[2J\x1b[Hfake agent ready\x1b[3;1Hshell>\x1b[6n' + colorAndStatus);
