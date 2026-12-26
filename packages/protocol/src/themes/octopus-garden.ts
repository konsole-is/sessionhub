import { midnight } from './built-in.ts';
import type { SectionId, Theme } from './theme.ts';

const pages: SectionId[] = ['overview', 'changes', 'git', 'reviews', 'projects', 'settings'];

export const octopusGarden: Theme = {
  id: 'octopus-garden',
  name: "Octopus's Garden",
  description:
    'The sessionhub octopus on its reef, with fish, jellyfish and a manta in deep water.',
  base: {
    ...midnight.base,
    background: { angle: 180, stops: ['#0a2f45', '#072238', '#051628'] },
    panel: '#0c2e42',
    border: { color: '#1f5a6e', width: 1, style: 'solid' },
    corners: 1.8,
    shadow: { color: '#010a14', strength: 0.45 },
    glow: { color: '#4fe0d0', strength: 0.12 },
    accent: '#4fe0d0',
    attention: '#ffb65c',
    success: '#7be0a0',
    danger: '#ff7d86',
    recording: '#ff7070',
    agent: '#ff8fdc',
    private: '#c9a6ff',
  },
  sections: {
    'floating-panel': {
      background: '#0c2e42',
      panel: { angle: 180, stops: ['#0a2f45', '#051628'] },
    },
    'title-bar': { background: { angle: 90, stops: ['#0b4256', '#0a3852', '#122f57'] } },
    sidebar: {
      background: { angle: 180, stops: ['#0b3b50', '#082c44', '#061a30'] },
      panel: '#0a2c42',
    },
    terminals: { background: '#051a2b' },
    dialogs: {
      background: '#1c2150',
      panel: '#161a42',
      border: { color: '#6a5fb0', width: 1, style: 'solid' },
      accent: '#ff8fdc',
      glow: { color: '#8a63c9', strength: 0.25 },
    },
  },
  states: {
    working: '#4fe0d0',
    'needs-you': '#ff6fd0',
    waiting: '#c9a6ff',
    idle: '#6fb4d6',
    done: '#7be0a0',
    ended: '#8aa6b5',
  },
  code: {
    comment: '#7da3b3',
    keyword: '#ff8fdc',
    string: '#8fe3b4',
    number: '#ffc57a',
    function: '#6fe3e8',
    type: '#c9b0ff',
    variable: '#e3f3f6',
    punctuation: '#8db1be',
  },
  added: '#6fdca0',
  removed: '#ff8a90',
  scenes: [
    { sections: ['sidebar'], place: 'bottom', drawing: 'octopus', opacity: 0.95, height: 284 },
    { sections: ['title-bar'], place: 'top', drawing: 'waves', opacity: 1 },
    { sections: pages, place: 'bottom', drawing: 'reef', opacity: 0.44, height: 200 },
    { sections: ['session', ...pages], place: 'fill', drawing: 'ocean', opacity: 0.55 },
  ],
  terminal: {
    cursor: '#ff4fc8',
    selection: '#4fe0d0',
    palette: [
      '#123448',
      '#ff7d86',
      '#7be0a0',
      '#ffc57a',
      '#6bb8ff',
      '#ff8fdc',
      '#4fe0d0',
      '#cfe6ec',
      '#7492a3',
      '#ffa3a8',
      '#a3efbf',
      '#ffdca6',
      '#9dd0ff',
      '#ffb2e7',
      '#92f2e8',
      '#ffffff',
    ],
  },
};
