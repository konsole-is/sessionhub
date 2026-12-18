import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isPageUrl } from './page-url.ts';

const page = resolve('/opt/My Apps 100%/sessionhub/resources/app/out/renderer/index.html');

describe('isPageUrl', () => {
  it('accepts the file URL of the page, with a fragment, for a path with % and a space', () => {
    expect(isPageUrl(`${pathToFileURL(page).href}#panel`, page)).toBe(true);
  });

  it('accepts the page when the URL escapes other characters than Node.js does', () => {
    const url = pathToFileURL(page).href.replace('index.html', '%69ndex.html');
    expect(isPageUrl(url, page)).toBe(true);
  });

  it('refuses another file, another scheme and a URL that does not parse', () => {
    expect(isPageUrl(pathToFileURL('/tmp/index.html').href, page)).toBe(false);
    expect(isPageUrl('https://example.com/index.html', page)).toBe(false);
    expect(isPageUrl('not a url', page)).toBe(false);
  });

  it('accepts any page of the dev server, and only of it, when devUrl is set', () => {
    expect(isPageUrl('http://localhost:5173/#main', page, 'http://localhost:5173')).toBe(true);
    expect(isPageUrl('http://localhost:5174/', page, 'http://localhost:5173')).toBe(false);
  });
});
