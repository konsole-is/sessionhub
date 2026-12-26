import { describe, expect, it } from 'vitest';
import { addressHash, readAddress, type PageAddress } from './page-address.ts';

describe('the address of a page', () => {
  it.each<PageAddress>([
    { page: 'main' },
    { page: 'main', session: 'a b&c=1#%' },
    { page: 'main', settings: 'autofix' },
    { page: 'panel' },
    { page: 'tour', tour: 'sessions' },
    { page: 'tour', tour: 'reviews', defaultAgent: 'codex' },
  ])('reads back %o', (address) => {
    expect(readAddress(addressHash(address))).toEqual(address);
    expect(readAddress(`#${addressHash(address)}`)).toEqual(address);
  });

  it.each(['', '#', '#nonsense', '#tour=nonsense', '#tour='])(
    'takes %j as the main page',
    (hash) => {
      expect(readAddress(hash)).toEqual({ page: 'main' });
    },
  );
});
