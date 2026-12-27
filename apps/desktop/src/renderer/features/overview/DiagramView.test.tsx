import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';
import { DiagramView } from './DiagramView.tsx';

const drawing = (content = '') => `<svg viewBox="0 0 800 400">${content}</svg>`;
const box = () => screen.getByRole('group', { name: 'Diagram' });
const drawnWidth = () => parseFloat(box().style.getPropertyValue('--drawn-width'));
const press = (name: string) => userEvent.setup().click(screen.getByRole('button', { name }));

it('fits the column until the reader zooms, and again after Fit', async () => {
  render(<DiagramView svg={drawing()} />);
  expect(drawnWidth()).toBeNaN();
  await press('Zoom in');
  expect(drawnWidth()).toBe(1000);
  await press('Fit');
  expect(drawnWidth()).toBeNaN();
});

it('zooms out below the natural size', async () => {
  render(<DiagramView svg={drawing()} />);
  await press('Zoom out');
  expect(drawnWidth()).toBe(640);
});

it.each(['ctrlKey', 'metaKey'])('zooms with the wheel and %s, and keeps the page still', (key) => {
  render(<DiagramView svg={drawing()} />);
  const scrolls = fireEvent.wheel(box(), { deltaY: -20, [key]: true });
  expect(scrolls).toBe(false);
  expect(drawnWidth()).toBeGreaterThan(800);
});

it('leaves the wheel alone to scroll the page', () => {
  render(<DiagramView svg={drawing()} />);
  expect(fireEvent.wheel(box(), { deltaY: -20 })).toBe(true);
  expect(drawnWidth()).toBeNaN();
});

it('scrolls the page to keep the point under the pointer while the box cannot scroll', () => {
  render(
    <div data-testid="page" style={{ overflowY: 'auto' }}>
      <DiagramView svg={drawing()} />
    </div>,
  );
  Object.defineProperty(box(), 'scrollTop', { get: () => 0, set: () => {} });
  fireEvent.wheel(box(), { deltaY: -20, ctrlKey: true, clientY: 100 });
  const grown = drawnWidth() / 800;
  expect(screen.getByTestId('page').scrollTop).toBeCloseTo(100 * grown - 100);
});

it('stops at a smallest and a largest size', () => {
  render(<DiagramView svg={drawing()} />);
  // jsdom measures no drawing, so each turn starts from the natural size here.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, drawnWidth() || 800, 400),
  );
  for (let turn = 0; turn < 40; turn++) fireEvent.wheel(box(), { deltaY: -500, ctrlKey: true });
  expect(drawnWidth()).toBe(3200);
  for (let turn = 0; turn < 40; turn++) fireEvent.wheel(box(), { deltaY: 500, ctrlKey: true });
  expect(drawnWidth()).toBe(80);
  vi.restoreAllMocks();
});

it('keeps a drawing at its size when it already fits below the smallest size', async () => {
  render(<DiagramView svg={drawing()} />);
  const measure = vi.spyOn(Element.prototype, 'getBoundingClientRect');
  measure.mockReturnValue(new DOMRect(0, 0, 40, 20));
  await press('Zoom out');
  expect(drawnWidth()).toBe(40);
  measure.mockRestore();
});

it('shows a drawing of unknown size without the zoom', () => {
  const marker = '<marker viewBox="0 0 10 10"></marker>';
  render(<DiagramView svg={`<svg>${marker}<text>Plan</text></svg>`} />);
  expect(screen.getByText('Plan')).toBeInTheDocument();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each(['href', 'xlink:href'])('opens a link with %s in the browser', (attribute) => {
  installBridge({});
  const openUrl = vi.spyOn(window.sessionhub!, 'openUrl');
  const link = `<a ${attribute}="https://example.com/plan"><text>Plan</text></a>`;
  render(<DiagramView svg={drawing(link)} />);
  const followed = fireEvent.click(screen.getByText('Plan'));
  expect(openUrl).toHaveBeenCalledWith('https://example.com/plan');
  expect(followed).toBe(false);
});
