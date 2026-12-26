import { describe, expect, it } from 'vitest';
import { fullSize, grownBounds, onScreen, zoomedSize, ZoomInForce } from './zoom.ts';

const screen = { x: 0, y: 0, width: 1366, height: 768 };

describe('zoomedSize', () => {
  it('scales a window with its page', () => {
    expect(zoomedSize({ width: 440, height: 164 }, 1.25, screen)).toEqual({
      width: 550,
      height: 205,
    });
  });

  it('never makes a window larger than the screen', () => {
    expect(zoomedSize({ width: 580, height: 430 }, 2, screen)).toEqual({
      width: 1160,
      height: 768,
    });
  });
});

describe('a screen that is smaller than the window', () => {
  // Electron reports a screen of 1 by 1 when it draws off screen.
  const none = { x: 0, y: 0, width: 1, height: 1 };

  it('stops the growth and never shrinks the window', () => {
    const size = { width: 320, height: 420 };
    expect(zoomedSize(size, 1, none)).toEqual(size);
    expect(zoomedSize(size, 1.5, none)).toEqual(size);
    expect(grownBounds({ x: 0, y: 0, ...size }, 1.5, none)).toEqual({ x: 0, y: 0, ...size });
  });

  it('still makes the window smaller for a zoom under 100%', () => {
    expect(zoomedSize({ width: 320, height: 420 }, 0.75, none)).toEqual({
      width: 240,
      height: 315,
    });
  });
});

describe('fullSize', () => {
  const full = { width: 320, height: 420 };

  it('gives a window back what the screen took from it', () => {
    const shown = zoomedSize(full, 2, screen);
    expect(shown).toEqual({ width: 640, height: 768 });
    expect(fullSize(shown, 2, { full, shown })).toEqual(full);
  });

  it('follows a window that the owner resized', () => {
    const last = { full, shown: { width: 640, height: 768 } };
    expect(fullSize({ width: 500, height: 600 }, 2, last)).toEqual({ width: 250, height: 300 });
    expect(fullSize({ width: 500, height: 600 }, 2)).toEqual({ width: 250, height: 300 });
    // The owner dragged a side edge only.
    expect(fullSize({ width: 500, height: 768 }, 2, last)).toEqual({ width: 250, height: 420 });
  });
});

describe('onScreen', () => {
  it('moves a window that would hang over an edge, and leaves the others', () => {
    expect(onScreen({ x: 200, y: 506, width: 880, height: 328 }, screen)).toEqual({
      x: 200,
      y: 440,
      width: 880,
      height: 328,
    });
    const inside = { x: 200, y: 56, width: 880, height: 328 };
    expect(onScreen(inside, screen)).toEqual(inside);
  });
});

describe('grownBounds', () => {
  it('keeps the corner of a window that has room to grow', () => {
    const bounds = { x: 16, y: 16, width: 320, height: 420 };
    expect(grownBounds(bounds, 1.5, screen)).toEqual({ x: 16, y: 16, width: 480, height: 630 });
  });

  it('moves a window back onto the screen when it grows over the edge', () => {
    const bounds = { x: 1030, y: 340, width: 320, height: 420 };
    expect(grownBounds(bounds, 1.5, screen)).toEqual({ x: 886, y: 138, width: 480, height: 630 });
  });

  it('follows a screen that does not start at the corner of the desktop', () => {
    const left = { x: -1366, y: 100, width: 1366, height: 768 };
    const bounds = { x: -400, y: 120, width: 320, height: 420 };
    expect(grownBounds(bounds, 2, left)).toEqual({ x: -640, y: 100, width: 640, height: 768 });
  });
});

describe('ZoomInForce', () => {
  it('knows the zoom of the open windows also when the file changed since', () => {
    let file = 100;
    const zoom = new ZoomInForce(() => file);
    expect(zoom.get()).toBe(100);
    file = 125;
    expect(zoom.get()).toBe(100);
    expect(zoom.change(125)).toBe(100);
    expect(zoom.get()).toBe(125);
  });
});
