import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkRendererMethod } from './renderer-methods.ts';

/** The methods that the renderer source passes to `request(`. */
function methodsTheRendererCalls(): string[] {
  const root = join(import.meta.dirname, '../renderer');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
    (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file),
  );
  const methods = new Set<string>();
  for (const file of files)
    for (const match of readFileSync(join(root, file), 'utf8').matchAll(/request\(\s*'([\w.]+)'/g))
      methods.add(match[1]!);
  return [...methods];
}

describe('checkRendererMethod', () => {
  it('allows every method that the renderer calls', () => {
    const methods = methodsTheRendererCalls();
    expect(methods).toContain('terminals.write');
    for (const method of methods) expect(() => checkRendererMethod(method)).not.toThrow();
  });

  it('refuses methods that only the CLI, the hooks or the MCP server call', () => {
    for (const method of ['config.set', 'hooks.event', 'mcp.call', 'daemon.stop', 'hello', 7])
      expect(() => checkRendererMethod(method)).toThrow(
        expect.objectContaining({ code: 'forbidden' }),
      );
  });
});
