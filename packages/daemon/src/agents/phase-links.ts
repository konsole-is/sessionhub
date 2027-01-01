import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';
import { z } from 'zod';
import {
  isWindowsPath,
  sessionPathKey,
  type Artifact,
  type DoneItem,
  type Phase,
  type PhaseLink,
} from '@sessionhub/protocol';
import { parseItemLink } from '../hosts/links.ts';

/** A link of a phase or a step: a web address or a file path, without other URL schemes. */
export const phaseLinkSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine((text) => [...text].every((char) => char >= ' '), 'one line of text')
  .refine(
    (text) => !/^[a-z][a-z0-9+.-]+:/i.test(text) || /^https?:\/\//i.test(text),
    'an https link or a file path',
  );

const sourceExtensions = new Set(
  `ts tsx mts cts js jsx mjs cjs vue svelte astro css scss sass less
   py pyi pyw rb php pl lua r jl java kt kts scala groovy clj cljs dart swift
   go rs c h cc cpp cxx hpp hh hxx m mm cs fs fsx vb zig asm s hs ex exs erl
   sh bash bats zsh fish ps1 psm1 bat cmd nsh nsi vim sql sol tf gradle cmake
   coffee vbs awk tcl pm raku cljc elm ml mli lisp scm cu cuh vhd vhdl sv svh
   f90 f95 pas d nim cr hrl razor cshtml`.split(/\s+/),
);
const buildFiles = new Set(['makefile', 'dockerfile', 'gemfile', 'rakefile', 'justfile']);

export function isSourceFile(path: string): boolean {
  const name = win32
    .basename(path.trim())
    .toLowerCase()
    .replace(/(?::\d+(?::\d+)?|#l\d+(?:-l\d+)?)$/, '');
  return buildFiles.has(name) || sourceExtensions.has(win32.extname(name).slice(1));
}

/**
 * Remove source files from phases and their steps in place. Return true if the agent
 * needs a reminder. Apply this to older reports too, without changing the event log.
 */
export function omitSourceLinks(
  phases: Phase[],
  artifacts: Pick<Artifact, 'id' | 'path' | 'url'>[],
): boolean {
  let omitted = false;
  const byId = new Map(artifacts.map((a) => [a.id, a]));
  for (const phase of phases) {
    for (const step of [phase, ...(phase.items ?? [])]) {
      if (!step.links?.length) continue;
      const urls = new Set(step.links.flatMap((link) => ('url' in link ? link.url : [])));
      step.links = step.links.flatMap<PhaseLink>((link) => {
        const artifact = link.kind === 'artifact' ? byId.get(link.artifactId) : undefined;
        const path = link.kind === 'file' ? link.path : artifact?.path;
        if (!path || !isSourceFile(path)) return link;
        const url = artifact?.url;
        if (url && /^https?:\/\//i.test(url) && phaseLinkSchema.safeParse(url).success) {
          if (urls.has(url)) return [];
          urls.add(url);
          return { kind: 'web', url };
        }
        omitted = true;
        return [];
      });
    }
  }
  return omitted;
}

export function savedCopySuffix(path: string): string {
  return copySuffix(isWindowsPath(path) ? sessionPathKey(path, path) : path);
}

function copySuffix(path: string): string {
  const source = createHash('sha256').update(path).digest('hex').slice(0, 12);
  const paths = isWindowsPath(path) ? win32 : posix;
  return `${source}-${paths.basename(path)}`;
}

export function resolveOverviewLinks(
  cwd: string,
  phases: Phase[],
  delivered: DoneItem[],
  artifacts: Artifact[],
  requested: number[],
): void {
  omitSourceLinks(phases, artifacts);
  const windows = isWindowsPath(cwd);
  const paths = windows ? win32 : posix;
  const hasCopies = artifacts.some((a) => a.savedCopy && a.path);
  if (!windows && !hasCopies) return;
  const steps = phases.flatMap((phase) => [phase, ...(phase.items ?? [])]);
  for (const step of [...steps, ...delivered]) {
    const links = step.links;
    if (!links) continue;
    for (const [index, link] of links.entries()) {
      if (link.kind !== 'file') continue;
      if (windows && /^[a-z]:(?![\\/])/i.test(link.path)) link.path = win32.resolve(cwd, link.path);
      if (!hasCopies) continue;
      const path = paths.resolve(cwd, link.path);
      const suffixes = [savedCopySuffix(path)];
      if (windows) suffixes.push(copySuffix(path));
      const target = sessionPathKey(cwd, path);
      const matches = artifacts.filter(
        ({ kind, path: stored, savedCopy, sessionId }) =>
          kind === 'file' &&
          stored &&
          (savedCopy
            ? suffixes.some((suffix) => paths.basename(stored) === `${sessionId}-${suffix}`)
            : sessionPathKey(cwd, stored) === target),
      );
      const shared = matches.find((a) => requested.includes(a.id)) ?? matches[0];
      if (shared?.savedCopy) links[index] = { kind: 'artifact', artifactId: shared.id };
    }
  }
}

/**
 * A link that report_status took as text: a pull request or an issue of a known code host,
 * an artifact of the session by its URL or path, another web page, or else a file path.
 */
export function readPhaseLink(text: string, artifacts: Artifact[]): PhaseLink {
  if (/^https?:\/\//i.test(text)) {
    const item = parseItemLink(text);
    // A link of unknown kind, such as an issue link that can lead to a pull request, reads as an issue.
    if (item) return { kind: item.kind === 'pr' ? 'pr' : 'issue', url: text, number: item.number };
    const artifact = artifacts.find((candidate) => candidate.url === text);
    return artifact ? { kind: 'artifact', artifactId: artifact.id } : { kind: 'web', url: text };
  }
  const artifact = artifacts.find((candidate) => candidate.path === text);
  return artifact ? { kind: 'artifact', artifactId: artifact.id } : { kind: 'file', path: text };
}

/** A link as read_status gives it, or null for an artifact that the session no longer has. */
export function phaseLinkText(link: PhaseLink, artifacts: Artifact[]): string | null {
  switch (link.kind) {
    case 'pr':
    case 'issue':
    case 'web':
      return link.url;
    case 'file':
      return link.path;
    case 'artifact': {
      const artifact = artifacts.find((candidate) => candidate.id === link.artifactId);
      return artifact?.url ?? artifact?.path ?? null;
    }
  }
}
