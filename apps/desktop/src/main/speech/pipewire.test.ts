// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { listReader } from './pipewire.ts';

describe('listReader', () => {
  const output =
    '[\n  {\n    "id": 1,\n    "info": [\n    ]\n  }\n]\n[\n  {\n    "id": 2\n  }\n]\n';

  it.each([1, 7, output.length])('gives each list whole from pieces of %i characters', (size) => {
    const onList = vi.fn();
    const read = listReader(onList);
    for (let at = 0; at < output.length; at += size) read(output.slice(at, at + size));
    expect(onList.mock.calls).toEqual([[[{ id: 1, info: [] }]], [[{ id: 2 }]]]);
  });

  it('gives a list before the next one starts', () => {
    const onList = vi.fn();
    listReader(onList)('[\n  {\n    "id": 1\n  }\n]\n[\n  {');
    expect(onList.mock.calls).toEqual([[[{ id: 1 }]]]);
  });

  it('throws when a list is not JSON', () => {
    expect(() => listReader(() => {})('[\n  {,\n]\n')).toThrow(SyntaxError);
  });
});
