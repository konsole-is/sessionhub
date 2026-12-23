import type xterm from '@xterm/headless';

function linkCore(term: xterm.Terminal) {
  return (
    term as unknown as {
      _core: {
        _inputHandler: {
          _curAttrData: {
            extended: {
              urlId: number;
              clone(): { urlId: number; underlineStyle: number };
            };
            getUnderlineColor(): number;
            isUnderlineColorRGB(): boolean;
            isUnderlineColorPalette(): boolean;
          };
        };
        _oscLinkService: { getLinkData(id: number): { uri: string } | undefined };
      };
    }
  )._core;
}

export function activeLink(term: xterm.Terminal) {
  const core = linkCore(term);
  const pen = core._inputHandler._curAttrData;
  const id = pen.extended.urlId;
  const uri = id && core._oscLinkService.getLinkData(id)?.uri;
  if (!uri) return '';
  // xterm reports a dashed underline while the link masks the program's style.
  const attributes = pen.extended.clone();
  attributes.urlId = 0;
  let style = attributes.underlineStyle ? '4:' + attributes.underlineStyle : '24';
  const color = pen.getUnderlineColor();
  if (pen.isUnderlineColorRGB())
    style += `;58;2;${color >> 16};${(color >> 8) & 255};${color & 255}`;
  else if (pen.isUnderlineColorPalette()) style += ';58;5;' + color;
  return '\x1b[' + style + 'm\x1b]8;;' + uri + '\x07';
}

// xterm 6 stores OSC 8 targets separately from the cell text. The serializer
// keeps the label but drops the URL unless we supply the link delimiters.
function linkId(cell: xterm.IBufferCell | undefined) {
  const data = cell as
    | (xterm.IBufferCell & {
        hasExtendedAttrs(): number;
        extended: { urlId: number };
      })
    | undefined;
  return data?.hasExtendedAttrs() ? data.extended.urlId : 0;
}

export function linkCell(
  term: xterm.Terminal,
  cell: xterm.IBufferCell,
  getCell: xterm.IBufferLine['getCell'],
  col: number,
): xterm.IBufferCell {
  const id = linkId(cell);
  if (!id || !cell.getChars()) return cell;
  const uri = linkCore(term)._oscLinkService.getLinkData(id)?.uri;
  if (!uri) return cell;
  const prev = getCell(col - 1);
  const start = linkId(prev?.getWidth() === 0 ? getCell(col - 2) : prev) !== id;
  const end = linkId(getCell(col + cell.getWidth())) !== id;
  if (!start && !end) return cell;
  const chars =
    (start ? '\x1b]8;;' + uri + '\x07' : '') + cell.getChars() + (end ? '\x1b]8;;\x07' : '');
  return Object.create(cell, { getChars: { value: () => chars } });
}

export function boundLinkMarkers(term: xterm.Terminal) {
  // With an ID, xterm reuses the marker when the same link redraws on the same row.
  type Link = { id?: string; uri: string };
  const links = (
    term as unknown as {
      _core: { _oscLinkService: { registerLink(data: Link): number } };
    }
  )._core._oscLinkService;
  const register = links.registerLink.bind(links);
  links.registerLink = (data) => register({ ...data, id: data.id ?? 'sessionhub' });
  const raw = (buffer: xterm.IBuffer) =>
    (
      buffer as unknown as {
        _buffer: { markers: xterm.IMarker[]; clearAllMarkers(): void };
      }
    )._buffer;
  term.parser.registerEscHandler({ final: 'c' }, () => {
    // Reset replaces both buffers but leaves the link service holding their markers.
    raw(term.buffer.normal).clearAllMarkers();
    raw(term.buffer.alternate).clearAllMarkers();
    return false;
  });
  term.parser.registerOscHandler(8, (data) => {
    const { markers } = raw(term.buffer.active);
    // A full-screen program can redraw links forever without scrolling their markers away.
    if (markers.length >= 2048) {
      for (const marker of markers.slice(0, 512)) marker.dispose();
    }
    return data.length > 8192;
  });
}
