import { MAX_SCENES } from './read-theme.ts';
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
  scenes: {
    about: `The moving drawings behind the content of the sections, as a list of at most ${MAX_SCENES}. A list replaces the whole list of the theme, so repeat each drawing that must stay. [] takes them all away. Text stays in front of a drawing.`,
    sections: 'a list of section ids, without terminals',
    place:
      'fill repeats the drawing over the section, and top repeats it along the top edge, both at the width and height of the svg element. bottom shows it once along the bottom edge, as wide as the section.',
    file: 'the path of your SVG file, of at most 256 KiB. sessionhub makes its own copy when the owner presses "Keep".',
    drawing: 'in place of file: the name of a drawing that a theme already has',
    opacity: '0 to 1',
    height: 'for bottom: 1 to 2000 pixels',
    offset: 'for bottom: the distance from the edge, 0 to 2000 pixels',
    svg: 'Start the file with <svg xmlns="http://www.w3.org/2000/svg" and give it a viewBox, without a style or an opacity on that element. The file must be valid XML. Animate it with CSS in a style element, or with SMIL. sessionhub refuses scripts, event handlers, links and embedded files. Move in steps, such as "animation: fall 20s steps(240) infinite" for 12 frames a second. Smooth motion takes about twice the processor time, all day long.',
  },
  text: 'sessionhub picks the text colors. It refuses backgrounds that no text is readable on.',
};
