import { describe, expect, it } from 'vitest';
import { githubSlug } from './links.ts';

describe('githubSlug', () => {
  it('reads owner/repo from SSH and HTTPS remotes of github.com only', () => {
    expect(githubSlug('git@github.com:Acme/Widgets.git')).toBe('acme/widgets');
    expect(githubSlug('https://github.com/acme/widgets')).toBe('acme/widgets');
    expect(githubSlug('ssh://git@github.com/acme/widgets.git')).toBe('acme/widgets');
    expect(githubSlug('https://evilgithub.com/acme/widgets.git')).toBeNull();
    expect(githubSlug('git@notgithub.com:acme/widgets.git')).toBeNull();
  });
});
