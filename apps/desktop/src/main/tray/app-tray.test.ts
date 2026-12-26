import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, SessionState } from '@sessionhub/protocol';
import { trayView } from '../../shared/tray-view.ts';
import { AppTray } from './app-tray.ts';
import calm from './icons/calm.png?inline';
import calmOneColor from './icons/calm-one-color.png?inline';
import needsYou from './icons/needs-you.png?inline';
import needsYouOneColor from './icons/needs-you-one-color.png?inline';
import { hasTray } from './tray-host.ts';

/** What the desktop shows of one icon. */
interface Shown {
  picture: string;
  title: string;
  toolTip: string;
  menu: MenuItemConstructorOptions[];
}
const icons = vi.hoisted(() => new Set<Shown>());
vi.mock('./tray-host.ts', () => ({ hasTray: vi.fn() }));
vi.mock('electron', () => {
  /** An image that knows the file that it was drawn from. */
  class Image {
    source: string;
    constructor(source = '') {
      this.source = source;
    }
    resize() {
      return this;
    }
    toPNG() {
      return this.source;
    }
    addRepresentation({ buffer }: { buffer: string }) {
      this.source = buffer;
    }
    setTemplateImage() {}
  }
  class Tray implements Shown {
    picture: string;
    title = '';
    toolTip = '';
    menu: MenuItemConstructorOptions[] = [];
    on = vi.fn();
    constructor(image: Image) {
      this.picture = image.source;
      icons.add(this);
    }
    setImage(image: Image) {
      this.picture = image.source;
    }
    setTitle(title: string) {
      this.title = title;
    }
    setToolTip(toolTip: string) {
      this.toolTip = toolTip;
    }
    setContextMenu(menu: MenuItemConstructorOptions[]) {
      this.menu = menu;
    }
    destroy() {
      icons.delete(this);
    }
  }
  return {
    Tray,
    Menu: { buildFromTemplate: (template: MenuItemConstructorOptions[]) => template },
    nativeImage: {
      createEmpty: () => new Image(),
      createFromDataURL: (source: string) => new Image(source),
      createFromBitmap: () => new Image('dot'),
    },
  };
});

const actions = { open: vi.fn(), openSession: vi.fn(), openPanel: vi.fn(), quit: vi.fn() };
let tray: AppTray;
beforeEach(() => {
  icons.clear();
  vi.mocked(hasTray).mockResolvedValue(true);
  tray = new AppTray(actions, trayView([]));
});

it('makes no icon on a desktop that shows none', async () => {
  vi.mocked(hasTray).mockResolvedValue(false);
  expect(await tray.sync(true)).toBe(false);
  expect(icons.size).toBe(0);
});

it('keeps the icon while the tray of the desktop is away', async () => {
  expect(await tray.sync(true)).toBe(true);
  vi.mocked(hasTray).mockResolvedValue(false);
  expect(await tray.sync(true)).toBe(false);
  expect(icons.size).toBe(1);
});

it('removes the icon when the setting goes off, also while an earlier check runs', async () => {
  await tray.sync(true);
  const earlier = tray.sync(true);
  expect(await tray.sync(false)).toBe(false);
  expect(await earlier).toBe(false);
  expect(icons.size).toBe(0);
});

it('makes one icon for two checks at the same time', async () => {
  await Promise.all([tray.sync(true), tray.sync(true)]);
  expect(icons.size).toBe(1);
});

describe.each([
  { platform: 'linux', calmIcon: calm, needsIcon: needsYou, count: '' },
  { platform: 'darwin', calmIcon: calmOneColor, needsIcon: needsYouOneColor, count: '1' },
])('the icon on $platform', ({ platform, calmIcon, needsIcon, count }) => {
  const real = process.platform;
  beforeEach(async () => {
    Object.defineProperty(process, 'platform', { value: platform });
    vi.resetModules();
    const { hasTray } = await import('./tray-host.ts');
    vi.mocked(hasTray).mockResolvedValue(true);
    const { AppTray } = await import('./app-tray.ts');
    tray = new AppTray(actions, trayView([]));
  });
  afterEach(() => void Object.defineProperty(process, 'platform', { value: real }));

  const cart = (state: SessionState) =>
    trayView([{ id: 'cart', title: 'Fix the cart', state, review: null, done: null } as Session]);

  it('follows a session that needs the user and then works again', async () => {
    await tray.sync(true);
    const [icon] = icons;
    expect(icon).toMatchObject({ picture: calmIcon, title: '' });

    tray.update(cart('needs_you'));
    expect(icon).toMatchObject({
      picture: needsIcon,
      title: count,
      toolTip: 'sessionhub: 1 needs you',
    });
    const row = icon!.menu.find(({ label }) => label === 'Fix the cart');
    row!.click!({} as never, undefined, {} as never);
    expect(actions.openSession).toHaveBeenLastCalledWith('cart');

    tray.update(cart('working'));
    expect(icon).toMatchObject({ picture: calmIcon, title: '', toolTip: 'sessionhub: 1 working' });
    expect(icon!.menu[0]!.label).toBe('1 working');
  });

  it('shows at once that a session already needs the user', async () => {
    tray.update(cart('needs_you'));
    await tray.sync(true);
    const [icon] = icons;
    expect(icon).toMatchObject({ picture: needsIcon, title: count });
  });

  it('leaves the menu alone when nothing changed', async () => {
    await tray.sync(true);
    tray.update(cart('working'));
    const [icon] = icons;
    const { menu } = icon!;
    tray.update(cart('working'));
    expect(icon!.menu).toBe(menu);
  });
});
