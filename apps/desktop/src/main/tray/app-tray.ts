import { Menu, nativeImage, Tray, type NativeImage } from 'electron';
import type { SessionState } from '@sessionhub/protocol';
import type { TrayView } from '../../shared/tray-view.ts';
import calm from './icons/calm.png?inline';
import calmOneColor from './icons/calm-one-color.png?inline';
import needsYou from './icons/needs-you.png?inline';
import needsYouOneColor from './icons/needs-you-one-color.png?inline';
import { hasTray } from './tray-host.ts';
import { trayMenu, type TrayActions } from './tray-menu.ts';

const mac = process.platform === 'darwin';

/** The width and height of the icon. Linux scales the one picture that it gets, so it gets a large one. */
const ICON_SIZE = { darwin: 18, win32: 16 }[process.platform as string] ?? 44;
const DOT_SIZE = 12;
const SCALES = [1, 1.25, 1.5, 2, 3];

function scaled(picture: NativeImage, size: number): NativeImage {
  const image = nativeImage.createEmpty();
  for (const scaleFactor of SCALES) {
    const pixels = Math.round(size * scaleFactor);
    const buffer = picture.resize({ width: pixels, height: pixels, quality: 'best' }).toPNG();
    image.addRepresentation({ scaleFactor, width: pixels, height: pixels, buffer });
  }
  return image;
}

function icon(waiting: boolean): NativeImage {
  const source = mac ? (waiting ? needsYouOneColor : calmOneColor) : waiting ? needsYou : calm;
  const image = scaled(nativeImage.createFromDataURL(source), ICON_SIZE);
  // macOS paints a template image black or white itself.
  if (mac) image.setTemplateImage(true);
  return image;
}

type Color = readonly [red: number, green: number, blue: number];
const atWork: Color = [0x5b, 0x8d, 0xef];
const dotColors: Partial<Record<SessionState, Color>> = {
  needs_you: [0xf0, 0xa0, 0x30],
  working: atWork,
  starting: atWork,
  waiting: atWork,
  idle: [0x3f, 0xb9, 0x73],
};

/** The dot of a state, as the sidebar shows it: a ring for a session that waits on other work. */
function drawDot(state: SessionState, done: boolean): NativeImage {
  const [red, green, blue] = dotColors[state] ?? [0x8d, 0x8d, 0x95];
  const size = 48;
  const pixels = Buffer.alloc(size * size * 4);
  const cover = (edge: number) => Math.min(1, Math.max(0, edge + 0.5));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2);
      const alpha = done
        ? Math.max(cover(14 - distance), 0.4 * cover(23 - distance))
        : cover(18 - distance) * (state === 'waiting' ? cover(distance - 10) : 1);
      // The bitmap holds blue, green, red and alpha, with the colors multiplied by alpha.
      pixels.set(
        [blue * alpha, green * alpha, red * alpha, 255 * alpha].map(Math.round),
        (y * size + x) * 4,
      );
    }
  return scaled(nativeImage.createFromBitmap(pixels, { width: size, height: size }), DOT_SIZE);
}

/** The icon of the app in the tray, while the setting is on and the desktop shows it. */
export class AppTray {
  private tray: Tray | null = null;
  private wanted = false;
  private shown = '';
  private readonly dots = new Map<string, NativeImage>();
  private readonly actions: TrayActions;
  private view: TrayView;

  constructor(actions: TrayActions, view: TrayView) {
    this.actions = actions;
    this.view = view;
  }

  /**
   * Adds or removes the icon. `wanted` is the setting. Resolves whether the desktop shows the
   * icon now, which can change while the app runs. An icon stays until the setting is off.
   */
  async sync(wanted: boolean): Promise<boolean> {
    this.wanted = wanted;
    // Without a tray service, Electron takes an old GTK icon, which can end the whole app.
    const found = wanted && (await hasTray(process.platform));
    if (!this.wanted) {
      this.tray?.destroy();
      this.tray = null;
      return false;
    }
    // The service can be away for a moment, such as behind a lock screen. The icon is then the
    // only way back to a hidden window, so it stays.
    if (found && !this.tray) this.add();
    return found;
  }

  private add(): void {
    this.tray = new Tray(icon(this.view.waiting > 0));
    // A click on macOS opens the menu.
    if (!mac) this.tray.on('click', () => this.actions.open());
    this.shown = '';
    this.draw();
  }

  update(view: TrayView): void {
    this.view = view;
    this.draw();
  }

  private draw(): void {
    // An open menu can close when it is replaced, so the same view leaves it alone.
    const next = JSON.stringify(this.view);
    if (!this.tray || next === this.shown) return;
    this.shown = next;
    const { waiting, summary } = this.view;
    this.tray.setImage(icon(waiting > 0));
    if (mac) this.tray.setTitle(waiting > 0 ? String(waiting) : '');
    this.tray.setToolTip(`sessionhub: ${summary}`);
    this.tray.setContextMenu(
      Menu.buildFromTemplate(
        trayMenu(this.view, this.actions, (state, done) => this.dot(state, done)),
      ),
    );
  }

  private dot(state: SessionState, done: boolean): NativeImage {
    const key = done ? 'done' : state;
    const known = this.dots.get(key);
    if (known) return known;
    const dot = drawDot(state, done);
    this.dots.set(key, dot);
    return dot;
  }
}
