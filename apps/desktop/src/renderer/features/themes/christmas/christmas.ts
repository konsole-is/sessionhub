import { midnight } from '../builtin.ts';
import type { SectionId, Theme } from '../theme.ts';
import lights from './lights.svg?raw';
import santa from './santa.svg?raw';
import snow from './snow.svg?raw';

const snowy: SectionId[] = [
  'sidebar',
  'session',
  'overview',
  'changes',
  'git',
  'reviews',
  'projects',
  'settings',
];

export const christmas: Theme = {
  id: 'christmas',
  name: 'Christmas',
  description: 'Snow over a pine forest, with Santa on his way through the sidebar.',
  seasonal: true,
  base: {
    ...midnight.base,
    background: { angle: 180, stops: ['#0b1a1c', '#0a1512'] },
    panel: '#12241f',
    border: { color: '#2b5141', width: 1, style: 'solid' },
    corners: 1.4,
    shadow: { color: '#020806', strength: 0.4 },
    glow: { color: '#ffd24a', strength: 0.15 },
    accent: '#ffd24a',
    attention: '#ff9d5c',
    success: '#5fd08a',
    danger: '#ff7b7b',
    agent: '#ffb38a',
  },
  sections: {
    'title-bar': { background: { angle: 90, stops: ['#5a1020', '#3a0c18', '#123021'] } },
    sidebar: {
      background: { angle: 180, stops: ['#12301f', '#0c2024', '#0a1a22'] },
      panel: '#0c1c18',
    },
    terminals: { background: '#0a1614' },
    dialogs: {
      background: '#3a0f1a',
      panel: '#270a12',
      border: { color: '#c99a3c', width: 1, style: 'solid' },
    },
  },
  states: {
    working: '#ffd24a',
    'needs-you': '#ff5c5c',
    waiting: '#8fd0ff',
    idle: '#5fd08a',
    done: '#5fd08a',
    ended: '#7d918a',
  },
  code: {
    comment: '#7fa090',
    keyword: '#ff8a8a',
    string: '#a5e0a0',
    number: '#ffd24a',
    function: '#ffe2a0',
    type: '#8fd0ff',
    variable: '#e4efe9',
    punctuation: '#8aa79b',
  },
  added: '#5fd08a',
  removed: '#ff7b7b',
  scenes: [
    ...snowy.map((section) => ({ section, place: 'fill' as const, svg: snow, opacity: 0.55 })),
    { section: 'session', place: 'top', svg: lights, opacity: 1 },
    { section: 'sidebar', place: 'bottom', svg: santa, opacity: 1, height: 110, offset: 52 },
  ],
  terminal: {
    cursor: '#ffd24a',
    selection: '#ffd24a',
    palette: [
      '#16302a',
      '#ff7b7b',
      '#5fd08a',
      '#ffd24a',
      '#7ab8ff',
      '#ff9ac0',
      '#7fe0d8',
      '#d5e4dd',
      '#7d918a',
      '#ff9d9d',
      '#8be6ac',
      '#ffe28a',
      '#a5d0ff',
      '#ffb8d4',
      '#a8f0ea',
      '#ffffff',
    ],
  },
};
