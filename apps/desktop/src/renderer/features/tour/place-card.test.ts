import { describe, expect, it } from 'vitest';
import { placeCard } from './place-card.ts';

const area = { left: 0, top: 32, width: 960, height: 568 };
const card = { width: 340, height: 220 };
const inside = ({ left, top }: { left: number; top: number }) =>
  left >= area.left &&
  top >= area.top &&
  left + card.width <= area.left + area.width &&
  top + card.height <= area.top + area.height;

describe('placeCard', () => {
  it('puts the card to the right of an element that leaves room there', () => {
    const at = placeCard({ left: 0, top: 100, width: 260, height: 300 }, card, area);
    expect(at.left).toBeGreaterThan(260);
    expect(inside(at)).toBe(true);
  });

  it('puts the card to the left of an element at the right edge', () => {
    const at = placeCard({ left: 600, top: 100, width: 360, height: 300 }, card, area);
    expect(at.left + card.width).toBeLessThan(600);
    expect(inside(at)).toBe(true);
  });

  it('puts the card below an element that is as wide as the window', () => {
    const at = placeCard({ left: 0, top: 40, width: 960, height: 200 }, card, area);
    expect(at.top).toBeGreaterThan(240);
    expect(inside(at)).toBe(true);
  });

  it('puts the card above a wide element at the bottom', () => {
    const at = placeCard({ left: 0, top: 400, width: 960, height: 200 }, card, area);
    expect(at.top + card.height).toBeLessThan(400);
    expect(inside(at)).toBe(true);
  });

  it('keeps the card in the window when the element fills it', () => {
    expect(inside(placeCard(area, card, area))).toBe(true);
  });

  it('covers the corner that the stop chooses when the element leaves no room', () => {
    const wide = { left: 280, top: 130, width: 680, height: 470 };
    expect(placeCard(wide, card, area, 'left')).toEqual({ left: 16, top: 364 });
    expect(placeCard(wide, card, area, 'right')).toEqual({ left: 604, top: 364 });
  });

  it('keeps the card in the window for an element at the bottom of a side', () => {
    expect(inside(placeCard({ left: 0, top: 560, width: 260, height: 40 }, card, area))).toBe(true);
  });

  it('puts the card in the middle without an element', () => {
    expect(placeCard(null, card, area)).toEqual({ left: 310, top: 206 });
  });
});
