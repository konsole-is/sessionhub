import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// @xterm/addon-unicode-graphemes 0.4.0 reads its table from the start of the memory of a Buffer.
// Node.js puts small Buffers at any place in shared memory, so the add-on sometimes failed to
// load in a test. The app window has no Buffer, and the add-on does not use one there.
Buffer.poolSize = 0;

afterEach(cleanup);
