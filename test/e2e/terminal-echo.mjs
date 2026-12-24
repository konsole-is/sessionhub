process.stdin.setRawMode(true);
process.stdin.pipe(process.stdout);
process.stdout.write('fake agent ready\r\n');
