import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { SessionWorkspace } from './preview';
import { samples } from './sessions';

afterEach(cleanup);
const button = (name: string) => screen.getByRole('button', { name });

test('Overview puts one Needs you action above Summary until the question is answered', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Overview" activityTab phoneDrawers />);
  const summary = screen.getByRole('heading', { name: 'Summary' });
  const request = screen.getByText('Needs you');
  expect(request.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const step = screen.getByText('Confirm the final artwork');
  expect(getComputedStyle(step).color).toBe(getComputedStyle(request).color);
  await user.click(screen.getByRole('button', { name: /Needs you.*pink octopus/ }));
  await user.click(button('Keep it'));
  await user.click(button('Close activity panel'));
  expect(screen.queryByText('Needs you')).toBeNull();
  const working = screen.getByText('Working');
  expect(getComputedStyle(step).color).toBe(getComputedStyle(working).color);
  expect(screen.getByText('Your last reply · Keep it')).toBeDefined();
});

test('a pending question keeps its image in Artifacts before and after the answer', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialPanel="Activity" />);
  expect(screen.queryByText('View changes')).toBeNull();
  expect(screen.queryByText('icon.png')).toBeNull();
  expect(screen.queryByRole('button', { name: 'View artwork' })).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Artifacts' }));
  await user.click(button('icon.png'));
  expect(screen.getByRole('img', { name: 'SessionHub app icon' })).toBeDefined();
  await user.click(button('Close image'));
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  await user.click(button('Keep it'));
  expect(screen.queryByText('View artwork')).toBeNull();
  expect(screen.queryByText('icon.png')).toBeNull();
  expect(screen.getByText('Session started')).toBeDefined();
  await user.click(screen.getByRole('tab', { name: 'Artifacts' }));
  expect(screen.getByText('icon.png')).toBeDefined();
});

test('a session with files and an attachment has no Activity shortcuts without a request', () => {
  const cart = samples.find((s) => s.id === 'cart')!;
  render(
    <SessionWorkspace
      width={390}
      initialPanel="Activity"
      initialSessions={[{ ...cart, attachment: samples[0]!.attachment }]}
    />,
  );
  expect(screen.getByText('Session started')).toBeDefined();
  expect(screen.queryByText('View changes')).toBeNull();
  expect(screen.queryByText('icon.png')).toBeNull();
  expect(screen.queryByText('Review threads')).toBeNull();
  expect(screen.queryByText('View artwork')).toBeNull();
});

test('a pending question does not link to an unrelated attachment', () => {
  const icon = samples.find((s) => s.id === 'icon')!;
  render(
    <SessionWorkspace
      width={390}
      initialPanel="Activity"
      initialSessions={[{ ...icon, attachment: { ...icon.attachment!, name: 'other.png' } }]}
    />,
  );
  expect(button('Keep it')).toBeDefined();
  expect(screen.queryByText('View artwork')).toBeNull();
  expect(screen.queryByText('other.png')).toBeNull();
});

test('the expanded review list keeps the other requests after one thread is resolved', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialPanel="Activity" />);
  await user.click(button('Review threads'));
  expect(screen.queryByLabelText('Review PR #84, src/brand.test.ts line 4')).toBeNull();
  await user.click(button('Review PR #84, src/brand.ts line 3'));
  expect(
    screen.getByText('Will the larger corner radius change the icon on iOS too?'),
  ).toBeDefined();
  await user.click(button('Resolve on GitHub'));
  await user.click(button('Confirm resolve'));
  await user.click(button('Back to activity'));
  await user.click(button('Review threads'));
  expect(screen.queryByLabelText('Review PR #84, src/brand.ts line 3')).toBeNull();
  expect(button('Review PR #84, app.json line 13')).toBeDefined();
  expect(button('Review PR #81, src/brand.ts line 4')).toBeDefined();
  expect(button('Keep it')).toBeDefined();
});

test('a question links to the requested PR and a separate waiting GitHub thread leaves Activity when resolved', async () => {
  const user = userEvent.setup();
  render(
    <SessionWorkspace
      width={390}
      initialPanel="Activity"
      initialSessions={samples.filter((s) => s.id === 'checkout')}
    />,
  );
  await user.click(button('View PR #135'));
  expect(screen.getByText('storefront · Pull request #135')).toBeDefined();
  await user.click(button('Back to activity'));
  await user.click(button('Review PR #135, src/checkout.css line 2'));
  expect(screen.getByText('storefront · PR #135')).toBeDefined();
  await user.click(button('Resolve on GitHub'));
  await user.click(button('Confirm resolve'));
  await user.click(button('Back to activity'));
  expect(screen.queryByLabelText('Review PR #135, src/checkout.css line 2')).toBeNull();
  expect(button('View PR #135')).toBeDefined();
  expect(button('Reply in chat')).toBeDefined();
});

test('the docked Activity panel opens the exact waiting thread beside the question', async () => {
  const user = userEvent.setup();
  render(
    <SessionWorkspace
      width={1120}
      initialPanel="Activity"
      initialSessions={samples.filter((s) => s.id === 'checkout')}
    />,
  );
  await user.click(button('View PR #135'));
  expect(screen.getByRole('tab', { name: 'Activity', selected: true })).toBeDefined();
  await user.click(screen.getAllByLabelText('Review PR #135, src/checkout.css line 2').at(-1)!);
  expect(screen.getByLabelText('Message Antigravity')).toBeDefined();
  expect(screen.getByRole('tab', { name: 'Activity', selected: true })).toBeDefined();
});
