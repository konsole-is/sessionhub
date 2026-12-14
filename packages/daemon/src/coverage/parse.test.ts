import { describe, expect, it } from 'vitest';
import {
  detectFormat,
  parseCobertura,
  parseCoverage,
  parseGoProfile,
  parseLcov,
  toRanges,
} from './parse.ts';

describe('coverage parsers', () => {
  it('reads LCOV line hits relative to the repository root', () => {
    const report =
      'TN:\nSF:/repo/src/a.ts\nDA:1,3\nDA:2,0\nend_of_record\nSF:src/b.ts\nDA:5,1\nend_of_record\n';
    expect(parseLcov(report, '/repo')).toEqual({
      'src/a.ts': { ran: [1], missed: [2] },
      'src/b.ts': { ran: [5], missed: [] },
    });
  });

  it('reads Cobertura line hits below its source folder', () => {
    const report = `<?xml version="1.0"?><coverage><sources><source>/repo/pkg</source></sources>
      <packages><package><classes><class name="m" filename="m.py"><lines>
      <line number="3" hits="0"/><line number="4" hits="2"/></lines></class></classes></package></packages></coverage>`;
    expect(parseCobertura(report, '/repo')).toEqual({ 'pkg/m.py': { ran: [4], missed: [3] } });
  });

  it('gives a self-closing class no lines of the class after it', () => {
    const report = `<coverage><sources><source>/repo</source></sources><classes>
      <class name="a" filename="a.py"/>
      <class name="b" filename="b.py"><lines><line number="1" hits="0"/></lines></class>
      </classes></coverage>`;
    expect(parseCobertura(report, '/repo')).toEqual({ 'b.py': { ran: [], missed: [1] } });
  });

  it('reads a few MB of unclosed tags, or of classes with no lines, quickly', () => {
    const reports = [
      `<coverage>${'<class filename="a.py">'.repeat(120_000)}`,
      `<coverage><class filename="a.py">${'<line number="1" '.repeat(150_000)}</class>`,
      `<coverage><class ${'filename="'.repeat(300_000)}></class>`,
      `<coverage>${'<class filename="a.py"><line number="1" hits="1"/>'.repeat(60_000)}`,
      `<coverage>${'<class filename="a.py"><methods/></class>'.repeat(40_000)}<line number="1" hits="1"/>`,
    ];
    const started = performance.now();
    for (const report of reports) parseCobertura(report, '/repo');
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it('refuses a Go cover profile whose blocks name too many lines', () => {
    const huge = Array.from({ length: 8 }, (_, i) => `f${i}.go:1.1,16000000.1 1 0`).join('\n');
    expect(() => parseGoProfile(`mode: set\n${huge}\n`, null)).toThrow('block of lines 1 to');
    expect(() => parseGoProfile('mode: set\na.go:9.1,2.1 1 1\n', null)).toThrow(
      'block of lines 9 to 2',
    );
    const many = Array.from({ length: 6 }, (_, i) => `f${i}.go:1.1,999999.1 1 0`).join('\n');
    expect(() => parseGoProfile(`mode: set\n${many}\n`, null)).toThrow('more than 5000000 lines');
  });

  it('refuses a Go block past the largest safe integer, and skips a number of 400 digits', () => {
    const at = (n: string) => `mode: set\nexample.com/m/a.go:${n}.1,${n}.2 1 1\n`;
    expect(() => parseGoProfile(at('9007199254740992'), 'example.com/m')).toThrow('block of lines');
    expect(() => parseGoProfile(at('0'), 'example.com/m')).toThrow('block of lines');
    expect(parseGoProfile(at('9'.repeat(400)), 'example.com/m')).toEqual({});
  });

  it('skips a line number that is no safe positive integer in LCOV and Cobertura', () => {
    const lcov = `SF:/r/a.ts\nDA:9007199254740993,1\nDA:0,1\nDA:${'9'.repeat(400)},1\nDA:3,1\nend_of_record\n`;
    expect(parseLcov(lcov, '/r')).toEqual({ 'a.ts': { ran: [3], missed: [] } });
    const cobertura = `<coverage><class filename="a.ts"><lines><line number="${'9'.repeat(400)}" hits="1"/><line number="4" hits="0"/></lines></class></coverage>`;
    expect(parseCobertura(cobertura, '/r')).toEqual({ 'a.ts': { ran: [], missed: [4] } });
  });

  it('reads Cobertura attributes in any order and quote style', () => {
    const report = `<coverage><sources><source>/repo</source></sources><classes>
      <class filename='b.py' name="b"><lines><line hits="3" branch="false" number="7"/>
      <line number='8' hits='0'/></lines></class></classes></coverage>`;
    expect(parseCobertura(report, '/repo')).toEqual({ 'b.py': { ran: [7], missed: [8] } });
  });

  it('places Go profile paths without a root go.mod, or of a nested module, by suffix', () => {
    const report =
      'mode: set\nexample.com/app/x.go:1.1,1.5 1 1\nexample.com/tools/gen/main.go:3.1,3.4 1 0\n';
    expect(parseGoProfile(report, null, ['x.go', 'tools/gen/main.go', 'main.go'])).toEqual({
      'x.go': { ran: [1], missed: [] },
      'tools/gen/main.go': { ran: [], missed: [3] },
    });
  });

  it('keeps a Go path of the root module where the module puts it', () => {
    const report = 'mode: set\nexample.com/app/pkg/x.go:1.1,1.5 1 1\n';
    expect(parseGoProfile(report, 'example.com/app', ['x.go'])).toEqual({
      'pkg/x.go': { ran: [1], missed: [] },
    });
  });

  it('does not place a Go path on a root file whose name other files share', () => {
    const report = 'mode: set\ngithub.com/x/y/util.go:1.1,1.5 1 1\n';
    expect(parseGoProfile(report, null, ['util.go', 'internal/util.go'])).toEqual({
      'github.com/x/y/util.go': { ran: [1], missed: [] },
    });
  });

  it('places the paths of a large Go profile in a large repository quickly', () => {
    const repo = Array.from({ length: 200_000 }, (_, i) => `pkg${i % 2000}/sub/file${i}.go`);
    const lines = ['mode: set'];
    for (let i = 0; i < 5000; i++)
      lines.push(`example.com/nested/pkg${i}/sub/f${i}.go:1.1,5.2 1 1`);
    const start = performance.now();
    parseGoProfile(lines.join('\n'), 'example.com/root', repo);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('reads a Go profile and strips the module path', () => {
    const report =
      'mode: set\nexample.com/app/internal/restore.go:10.2,12.3 2 1\nexample.com/app/internal/restore.go:14.2,14.9 1 0\n';
    expect(parseGoProfile(report, 'example.com/app')).toEqual({
      'internal/restore.go': { ran: [10, 11, 12], missed: [14] },
    });
  });

  it('counts a line as run when any block covering it ran', () => {
    const report = 'mode: count\nm/a.go:1.1,2.1 1 0\nm/a.go:2.1,3.1 1 4\n';
    expect(parseGoProfile(report, 'm')['a.go']).toEqual({ ran: [2, 3], missed: [1] });
  });

  it('detects each format from its content', () => {
    expect(detectFormat('mode: set\n')).toBe('go');
    expect(detectFormat('<?xml version="1.0"?><coverage>')).toBe('cobertura');
    expect(detectFormat('TN:\nSF:a\n')).toBe('lcov');
    expect(detectFormat('hello')).toBeNull();
  });

  it('refuses a file in no known format', () => {
    expect(() => parseCoverage('hello', '/repo', null)).toThrow(/not an LCOV report/);
  });

  it('merges consecutive lines into ranges', () => {
    expect(toRanges([1, 2, 3, 7, 9, 10])).toEqual([
      [1, 3],
      [7, 7],
      [9, 10],
    ]);
    expect(toRanges([])).toEqual([]);
  });
});
