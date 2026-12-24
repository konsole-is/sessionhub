/** A solid color as `#rrggbb`, or a gradient of 2 to 4 of them. */
export type Fill = string | { angle: number; stops: string[] };

/** What the whole app sets, and what a section can replace. */
export interface Look {
  background: Fill;
  panel: Fill;
  border: { color: string; width: number; style: 'solid' | 'dashed' | 'dotted' };
  /** Scales the corner sizes: 0 is square, 1 is the size of Midnight. */
  corners: number;
  /** The strength goes from 0 to 1. */
  shadow: { color: string; strength: number };
  glow: { color: string; strength: number };
  accent: string;
  attention: string;
  success: string;
  danger: string;
  recording: string;
  agent: string;
  private: string;
  interfaceFont: string;
  codeFont: string;
}

export const sectionIds = [
  'title-bar',
  'sidebar',
  'session',
  'terminals',
  'overview',
  'changes',
  'git',
  'reviews',
  'projects',
  'settings',
  'dialogs',
  'floating-panel',
] as const;
export type SectionId = (typeof sectionIds)[number];

export const sectionLabels: Record<SectionId, string> = {
  'title-bar': 'Title bar',
  sidebar: 'Sidebar',
  session: 'Session header and tabs',
  terminals: 'Terminals',
  overview: 'Overview',
  changes: 'Changes',
  git: 'Git',
  reviews: 'Reviews',
  projects: 'Projects',
  settings: 'Settings',
  dialogs: 'Dialogs and menus',
  'floating-panel': 'Floating panel',
};

export const stateIds = ['working', 'needs-you', 'waiting', 'idle', 'done', 'ended'] as const;
export type StateId = (typeof stateIds)[number];

export const codeIds = [
  'comment',
  'keyword',
  'string',
  'number',
  'function',
  'type',
  'variable',
  'punctuation',
] as const;
export type CodeId = (typeof codeIds)[number];

/**
 * An animated drawing behind the content of some sections. The contrast rule does not count it: text
 * stays in front, and how well it reads over the drawing is up to the author.
 */
export interface Scene {
  sections: SectionId[];
  /** `fill` repeats the drawing over a section, and `top` and `bottom` put it along that edge. */
  place: 'fill' | 'top' | 'bottom';
  /**
   * The name of an SVG image. The app holds the images of the built-in themes, and the daemon holds
   * those that an agent brought.
   */
  drawing: string;
  /** From 0 to 1. */
  opacity: number;
  /** For `bottom`: the height, and the distance from the edge, in pixels. */
  height?: number;
  offset?: number;
}

export interface Theme {
  id: string;
  name: string;
  description: string;
  /** Marks a built-in theme for a time of the year. It is never applied by itself. */
  seasonal?: boolean;
  base: Look;
  sections: Partial<Record<SectionId, Partial<Look>>>;
  states: Record<StateId, string>;
  code: Record<CodeId, string>;
  added: string;
  removed: string;
  scenes?: Scene[];
  terminal: {
    cursor: string;
    selection: string;
    /** The 16 standard colors, black to white and then the bright ones. Null keeps those of xterm.js. */
    palette: string[] | null;
  };
}
