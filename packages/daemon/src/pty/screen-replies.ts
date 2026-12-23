import type xterm from '@xterm/headless';

type ColorEvent =
  | { type: 0; index: number }
  | { type: 1; index: number; color: number[] }
  | { type: 2; index?: number };

const colorCode = (index: number) => (index < 256 ? '4;' + index : String(index - 256 + 10));
const hex = (component: number) => component.toString(16).padStart(2, '0');

// The screen cannot reproduce a query at its original cursor position. Keep
// xterm's answers until the client reports how much output it has processed.
export class ScreenReplies {
  private readonly pending: { end: number; reply: string | number }[] = [];
  private readonly palette = new Map<number, number[]>();

  constructor(term: xterm.Terminal) {
    term.onData((data) => this.record(data));
    const { _core } = term as unknown as {
      _core: { _inputHandler: { onColor(listener: (events: ColorEvent[]) => void): void } };
    };
    _core._inputHandler.onColor((events) => {
      for (const event of events) {
        if (event.type === 1) this.palette.set(event.index, event.color);
        else if (event.type === 2) {
          if (event.index !== undefined) this.palette.delete(event.index);
          else {
            for (const index of this.palette.keys()) {
              if (index < 256) this.palette.delete(index);
            }
          }
        } else {
          const color = this.palette.get(event.index);
          if (!color) this.record(event.index);
          else {
            const rgb = color.map((c) => hex(c).repeat(2)).join('/');
            this.record(`\x1b]${colorCode(event.index)};rgb:${rgb}\x1b\\`);
          }
        }
      }
    });
  }

  private record(reply: string | number) {
    if (this.pending.length === 256) this.pending.shift();
    this.pending.push({ end: 0, reply });
  }

  finishWrite(end: number) {
    for (let i = this.pending.length - 1; i >= 0 && !this.pending[i]!.end; i--) {
      this.pending[i]!.end = end;
    }
  }

  snapshot(parsed: number) {
    let colors = '';
    const pendingReplies = [];
    for (const { end, reply } of this.pending) {
      if (end <= parsed) continue;
      if (typeof reply === 'string') pendingReplies.push(reply);
      else {
        // Only the desktop knows the theme. Ask before applying palette changes.
        colors += `\x1b]${colorCode(reply)};?\x07`;
        pendingReplies.push(null);
      }
    }
    for (const [index, color] of this.palette)
      colors += `\x1b]${colorCode(index)};#${color.map(hex).join('')}\x07`;
    return { colors, pendingReplies };
  }
}
