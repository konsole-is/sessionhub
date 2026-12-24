import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { SaxesParser, type SaxesAttributeNS, type SaxesTagNS } from 'saxes';
import { writeAtomically } from '../fs/atomic-write.ts';
import { readRegularFile } from '../fs/regular-file.ts';

/** The largest SVG file that a theme can hold. */
export const MAX_DRAWING_BYTES = 256 * 1024;

export interface Drawing {
  /** Names the content, so the same drawing has one name in every theme. */
  name: string;
  svg: string;
}

const storedName = /^drawing-[0-9a-f]{40}$/;

const SVG = 'http://www.w3.org/2000/svg';
const XHTML = 'http://www.w3.org/1999/xhtml';
const XMLNS = 'http://www.w3.org/2000/xmlns/';

const LINK = 'a link to something outside the file, or an embedded file';
const SCRIPT = 'a script';

/** Style rules that reach outside the file. A backslash can hide one of the others. */
const outside = /:\/\/|url\(\s*(?:["']\s*)?[^#"'\s]|@import|image-set\(|\\/i;

function heldByElement({ local, uri }: SaxesTagNS): string | null {
  if (/^script$/i.test(local)) return SCRIPT;
  if (/^foreignObject$/i.test(local)) return 'a foreignObject element';
  return uri === XHTML ? 'an HTML element' : null;
}

function heldByAttribute({ local, prefix, uri, value }: SaxesAttributeNS): string | null {
  if (uri === XMLNS) return null;
  if (/^on/i.test(local)) return 'an event handler';
  if (/javascript\s*:/i.test(value)) return SCRIPT;
  if (local === 'attributeName' && /(?:^|:)href\s*$/i.test(value)) return 'an animation of a link';
  const leaves = /^href$/i.test(local) && !value.trim().startsWith('#');
  const newBase = prefix === 'xml' && local === 'base';
  return leaves || newBase || outside.test(value) ? LINK : null;
}

function rootProblem({ uri, attributes }: SaxesTagNS): string | null {
  if (uri !== SVG) return `needs xmlns="${SVG}" on the svg element`;
  if (attributes.opacity)
    return 'has an opacity on the svg element. Set the opacity of the scene instead';
  if (attributes.style)
    return 'has a style on the svg element. Use a style element in the file instead';
  return null;
}

/**
 * Returns why sessionhub does not take the text as a drawing, or null for one that it takes. The
 * app shows a drawing as an image, which runs no scripts and loads no files. The rules refuse a
 * file with such parts early, with a reason that its author can act on.
 */
function problemOf(svg: string): string | null {
  if (!/^<svg[\s>]/.test(svg) || !svg.endsWith('</svg>'))
    return 'must start with <svg, end with </svg>, and have no comment around them';
  let problem: string | null = null;
  const holds = (what: string | null) => {
    if (what) problem ??= `holds ${what}`;
  };
  // The text directly in each open element. A comment or an element can cut a style rule in two.
  const texts: string[] = [];
  const addText = (text: string) => {
    if (texts.length) texts.push(texts.pop() + text);
  };
  const parser = new SaxesParser({ xmlns: true });
  parser.on('error', ({ message }) => (problem ??= `is not valid XML. ${message}`));
  parser.on('processinginstruction', () => holds('a processing instruction'));
  parser.on('text', addText);
  parser.on('cdata', addText);
  parser.on('opentag', (tag) => {
    if (!texts.length) problem ??= rootProblem(tag);
    texts.push('');
    holds(heldByElement(tag));
    for (const attribute of Object.values(tag.attributes)) holds(heldByAttribute(attribute));
  });
  parser.on('closetag', ({ local }) => {
    const text = texts.pop() ?? '';
    if (/^style$/i.test(local) && outside.test(text)) holds(LINK);
  });
  parser.write(svg).close();
  return problem;
}

/** Reads an SVG file. Throws with the reason for one that cannot be a drawing. */
export function readDrawing(path: string): Drawing {
  const file = readRegularFile(path, MAX_DRAWING_BYTES, { followSymlinks: true });
  if (!file) throw new Error(`there is no file ${path} that sessionhub can read`);
  if (file.truncated) throw new Error(`${path} is larger than ${MAX_DRAWING_BYTES / 1024} KiB`);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes);
  } catch {
    throw new Error(`${path} is not a text in UTF-8`);
  }
  const svg = text.replace(/^\s*<\?xml\s[^>]*\?>/, '').trim();
  const problem = problemOf(svg);
  if (problem) throw new Error(`${path} ${problem}`);
  const hash = createHash('sha256').update(svg).digest('hex').slice(0, 40);
  return { name: `drawing-${hash}`, svg };
}

/** The copies of the drawings that the owner kept, one file for each, in `dir`. */
export class DrawingStore {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  /** The SVG text, or null for a drawing that is not here. */
  get(name: string): string | null {
    if (!storedName.test(name)) return null;
    try {
      return readFileSync(this.path(name), 'utf8');
    } catch {
      return null;
    }
  }

  add({ name, svg }: Drawing): void {
    mkdirSync(this.dir, { recursive: true });
    writeAtomically(this.path(name), svg);
  }

  /** Deletes each drawing that `json` does not name. The text can be JSON that does not parse. */
  keepOnly(json: string): void {
    const text = json.replace(/\\u([0-9a-f]{4})/gi, (_, code: string) =>
      String.fromCharCode(parseInt(code, 16)),
    );
    let files: string[];
    try {
      files = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const file of files) {
      const name = file.replace(/\.svg$/, '');
      if (storedName.test(name) && !text.includes(name))
        rmSync(join(this.dir, file), { force: true });
    }
  }

  private path(name: string): string {
    return join(this.dir, `${name}.svg`);
  }
}
