import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { SaxesParser } from 'saxes';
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

/**
 * What a drawing cannot hold. The app shows a drawing as an image, which runs no scripts and loads
 * no files. These rules refuse such a file early, with a reason that its author can act on.
 */
const refused: Array<[pattern: RegExp, what: string]> = [
  [/<!(?!--|\[CDATA\[)/, 'a document type or an entity'],
  [/<\?/, 'a processing instruction'],
  [/&#/, 'a character reference such as &#65;'],
  [/<(?:[\w.-]+:)?script(?![\w.-])|javascript\s*:/i, 'a script'],
  [/<(?:[\w.-]+:)?foreignObject(?![\w.-])/i, 'a foreignObject element'],
  [/[\s"'/](?:[\w.-]+:)?on[a-z]+\s*=/i, 'an event handler'],
  [
    /:\/\/|href\s*=\s*["']\s*[^#\s]|url\(\s*(?:["']\s*)?[^#"'\s]|xml:base|@import|image-set\(|\\/i,
    'a link to something outside the file, or an embedded file',
  ],
  [/attributeName\s*=\s*["']\s*(?:[\w.-]+:)?href/i, 'an animation of a link'],
];

/** Returns why sessionhub does not take the text as a drawing, or null for one that it takes. */
function problemOf(svg: string): string | null {
  const root = /^<svg(?=[\s>])(?:"[^"]*"|'[^']*'|[^'">])*>/.exec(svg)?.[0];
  if (!root || !svg.endsWith('</svg>'))
    return 'must start with <svg, end with </svg>, and have no comment around them';
  if (!/\sxmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/.test(root))
    return 'needs xmlns="http://www.w3.org/2000/svg" on the svg element';
  if (/\sopacity\s*=/.test(root))
    return 'has an opacity on the svg element. Set the opacity of the scene instead';
  if (/\sstyle\s*=/.test(root))
    return 'has a style on the svg element. Use a style element in the file instead';
  const content = svg.replace(/\sxmlns(?::[\w.-]+)?\s*=\s*(?:"[^"]*"|'[^']*')/g, '');
  const found = refused.find(([pattern]) => pattern.test(content));
  return found ? `holds ${found[1]}` : xmlProblem(svg);
}

function xmlProblem(svg: string): string | null {
  const parser = new SaxesParser({ xmlns: true });
  let first: Error | null = null;
  parser.on('error', (error) => (first ??= error));
  parser.write(svg).close();
  return first && `is not valid XML. ${(first as Error).message}`;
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
