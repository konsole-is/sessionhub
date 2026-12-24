import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DrawingStore, MAX_DRAWING_BYTES, readDrawing } from './drawings.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sessionhub-drawings-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const open = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9">';
const svg = (content: string) => `${open}${content}</svg>`;
const read = (content: string | Uint8Array) => {
  const path = join(dir, 'drawing.svg');
  writeFileSync(path, content);
  return readDrawing(path);
};

describe('readDrawing', () => {
  it('takes an animated drawing that uses only its own parts', () => {
    const text = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 9 9">
<style>@keyframes fall { to { transform: translateY(9px) } } .a { animation: fall 2s steps(24) infinite }</style>
<!-- one button, see https://a.example -->
<title>Rain &#38; snow</title>
<defs><linearGradient id="g"><stop stop-color="#fff"/></linearGradient><g id="s"><path d="M0 0h9"/></g></defs>
<use href="#s" class="a" fill="url(#g)"/><use xlink:href="#s" fill="url('#g')"/>
<circle r="2"><animate attributeName="r" values="1;2" dur="1s" repeatCount="indefinite"/></circle>
</svg>`;
    expect(read(text).svg).toBe(text);
  });

  it('gives the same content the same name, whatever stands around it', () => {
    const { name } = read(svg('<g/>'));
    expect(name).toMatch(/^drawing-[0-9a-f]{40}$/);
    expect(read(`\ufeff<?xml version="1.0"?>\n${svg('<g/>')}\n`)).toEqual({
      name,
      svg: svg('<g/>'),
    });
    expect(read(svg('<b/>')).name).not.toBe(name);
  });

  it.each([
    ['a script', svg('<script>alert(1)</script>'), 'a script'],
    ['a script with a prefix', svg('<é:script xmlns:é="http://www.w3.org/2000/svg"/>'), 'a script'],
    ['a javascript link', svg('<a href="javascript:x()"/>'), 'a script'],
    ['an event handler', svg('<g onload="x()"/>'), 'an event handler'],
    [
      'a handler inside what looks like a namespace',
      svg(`<g id=' xmlns="' onload="x()" class='"'/>`),
      'an event handler',
    ],
    [
      'an HTML element',
      svg('<img xmlns="http://www.w3.org/1999/xhtml" src="b"/>'),
      'an HTML element',
    ],
    ['foreign HTML', svg('<foreignObject/>'), 'a foreignObject'],
    ['an outside image', svg('<image href="//a.example/b.png"/>'), 'a link'],
    ['an embedded image', svg('<image href="data:image/png;base64,AA"/>'), 'a link'],
    ['an outside fill', svg('<g fill="url(b.svg#x)"/>'), 'a link'],
    ['another base for links', svg('<g xml:base="b.svg"><use href="#a"/></g>'), 'a link'],
    ['an import', svg('<style>@import "b.css"</style>'), 'a link'],
    ['an import in two parts', svg('<style>@imp<!-- -->ort "b.css"</style>'), 'a link'],
    ['an import around an element', svg('<style>@imp<g>x</g>ort "b.css"</style>'), 'a link'],
    ['an import in CDATA', svg('<style><![CDATA[@import "b.css"]]></style>'), 'a link'],
    ['a hidden import', svg('<style>@\\69mport "b.css"</style>'), 'a link'],
    ['a hidden handler', svg('<a href="&#106;avascript:x()"/>'), 'a script'],
    ['an entity', `<!DOCTYPE svg [<!ENTITY a "b">]>${svg('')}`, 'must start with <svg'],
    ['a style sheet link', svg('<?xml-stylesheet href="#a"?>'), 'a processing instruction'],
    [
      'an animated link',
      svg('<use><set attributeName="href" to="b.svg#p"/></use>'),
      'an animation',
    ],
    [
      'an animated link with a prefix',
      svg('<use><animate values="#a;b.svg#p" attributeName = "xlink:href"/></use>'),
      'an animation',
    ],
    ['an open element', svg('<g>'), 'is not valid XML'],
    ['a second drawing', svg('') + svg(''), 'is not valid XML'],
    ['an attribute that is there twice', svg('<g id="a" id="b"/>'), 'is not valid XML'],
    ['a prefix without a namespace', svg('<use xlink:href="#a"/>'), 'is not valid XML'],
    ['an unknown entity', svg('<text>&nbsp;</text>'), 'is not valid XML'],
    ['HTML', '<html></html>', 'must start with <svg'],
    ['a drawing that is cut off', `${open}<g>`, 'must start with <svg'],
    ['no namespace', '<svg viewBox="0 0 9 9"></svg>', 'needs xmlns='],
    ['an opacity of its own', svg('').replace('<svg', '<svg opacity="1"'), 'has an opacity'],
    ['a style of its own', svg('').replace('<svg', '<svg style="opacity:1"'), 'has a style'],
  ])('refuses %s', (_, content, reason) => {
    expect(() => read(content)).toThrow(reason);
  });

  it('refuses a missing file, a folder, a file that is not text and one that is too large', () => {
    expect(() => readDrawing(join(dir, 'gone.svg'))).toThrow('there is no file');
    expect(() => readDrawing(dir)).toThrow('there is no file');
    expect(() => read(new Uint8Array([0x89, 0x50, 0xff]))).toThrow('is not a text in UTF-8');
    const full = svg(' '.repeat(MAX_DRAWING_BYTES - svg('').length));
    expect(read(full).svg).toBe(full);
    expect(() => read(`${full} `)).toThrow('is larger than 256 KiB');
  });
});

describe('DrawingStore', () => {
  it('gives back what it holds, and null for anything else', () => {
    const store = new DrawingStore(join(dir, 'store'));
    const drawing = read(svg('<g/>'));
    expect(store.get(drawing.name)).toBeNull();
    store.add(drawing);
    expect(store.get(drawing.name)).toBe(drawing.svg);
    expect(store.get('../drawing')).toBeNull();
  });

  it('deletes only the drawings that the text does not name', () => {
    const store = new DrawingStore(join(dir, 'store'));
    expect(() => store.keepOnly('')).not.toThrow();
    mkdirSync(join(dir, 'store'));
    writeFileSync(join(dir, 'store', 'notes.txt'), '');
    const drawings = ['<g/>', '<b/>', '<a/>'].map((content) => read(svg(content)));
    for (const drawing of drawings) store.add(drawing);
    const [used, escaped] = drawings.map(({ name }) => name);
    const json = JSON.stringify({ scenes: [{ drawing: used }, { drawing: escaped }] });
    store.keepOnly(
      json.replace(escaped!, escaped!.replace('d', '\\u0064').replace('-', '\\u002D')),
    );
    expect(readdirSync(join(dir, 'store')).sort()).toEqual(
      [`${used}.svg`, `${escaped}.svg`, 'notes.txt'].sort(),
    );
  });
});
