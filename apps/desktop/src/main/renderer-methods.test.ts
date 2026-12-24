import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkRendererMethod, RENDERER_METHODS } from './renderer-methods.ts';

/**
 * The methods that the renderer source passes to `request(`. Throws on a call with a
 * method that is not a string literal, outside the wrapper in api/bridge.ts.
 */
function methodsTheRendererCalls(): string[] {
  const root = join(import.meta.dirname, '../renderer');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
    (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file),
  );
  const methods = new Set<string>();
  for (const file of files) {
    const source = readFileSync(join(root, file), 'utf8');
    for (const match of source.matchAll(/\brequest(?:<[^>]*>)?\(\s*([^)\s][^,)]*)/g)) {
      const literal = /^'([\w.]+)'$/.exec(match[1]!.trim());
      if (literal) methods.add(literal[1]!);
      else if (file !== join('api', 'bridge.ts'))
        throw new Error(`${file}: request(${match[1]}) does not name its method`);
    }
  }
  return [...methods];
}

/** The methods of the review view, which the allowlist holds before the renderer calls them. */
const REVIEW_METHODS = [
  'reviews.start',
  'reviews.get',
  'reviews.readFile',
  'reviews.addDraft',
  'reviews.updateComment',
  'reviews.propose',
  'reviews.submit',
];

/** The methods of setup, which the allowlist holds before the renderer calls them. */
const SETUP_METHODS = ['setup.folders', 'setup.github'];

describe('checkRendererMethod', () => {
  it('allows exactly the methods that the renderer calls, and those of the review view and setup', () => {
    const methods = methodsTheRendererCalls();
    expect(methods).toContain('terminals.write');
    expect([...RENDERER_METHODS].sort()).toEqual(
      [...new Set([...methods, ...REVIEW_METHODS, ...SETUP_METHODS])].sort(),
    );
    for (const method of methods) expect(() => checkRendererMethod(method)).not.toThrow();
  });

  it('refuses methods that only the CLI, the hooks or the MCP server call', () => {
    for (const method of ['config.set', 'hooks.event', 'mcp.call', 'daemon.stop', 'hello', 7])
      expect(() => checkRendererMethod(method)).toThrow(
        expect.objectContaining({ code: 'forbidden' }),
      );
  });
});
