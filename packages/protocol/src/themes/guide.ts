import { codeIds, sectionLabels, stateIds } from './theme.ts';

const color = 'a color such as "#8fb4ff"';
const fill = `${color}, or a gradient { "angle": degrees, "stops": [2 to 4 colors] }`;
const strength = { color, strength: '0 to 1' };

/** Every value of a theme with what it accepts, as an agent reads it. */
export const themeGuide = {
  name: '1 to 40 characters',
  base: {
    background: fill,
    panel: `${fill}, for the cards, menus and fields on the background`,
    border: { color, width: '0 to 3', style: 'solid, dashed or dotted' },
    corners: '0 to 3: 0 is square and 1 is normal',
    shadow: strength,
    glow: { ...strength, about: 'light around panels' },
    accent: `${color}, for links, buttons and what is selected`,
    attention: color,
    success: color,
    danger: color,
    recording: color,
    agent: `${color}, for what an agent wrote`,
    private: `${color}, for private discussions`,
    interfaceFont: 'installed fonts with commas between them, such as "Inter, sans-serif"',
    codeFont: 'the same, for code and terminals',
  },
  sections: {
    about:
      'An object by section id. Each one takes any values of base, and replaces them in that section. A null in place of the object takes away what the section replaces. Terminals take no gradient as the background.',
    ids: sectionLabels,
  },
  states: { about: 'The color of the dot of each session state.', ids: stateIds, accepts: color },
  code: { about: 'The colors of code.', ids: codeIds, accepts: color },
  added: `${color}, for added lines of a diff`,
  removed: `${color}, for removed lines of a diff`,
  terminal: {
    cursor: color,
    selection: color,
    palette: '16 colors, black to white and then the bright ones, or null for the standard ones',
  },
  scenes: '[] takes the moving drawings of a theme away',
  text: 'sessionhub picks the text colors. It refuses backgrounds that no text is readable on.',
};
