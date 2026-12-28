import { expect, it } from 'vitest';
import type { Notifications } from '@sessionhub/protocol';
import { Notifier } from './notifier.ts';

it('sends one notification for each topic, session and folder that changed in one tick', async () => {
  const notifier = new Notifier();
  const events: Notifications['changed'][] = [];
  notifier.on('changed', (event) => events.push(event));
  notifier.changed('changes', 's', '/work/a');
  notifier.changed('changes', 's', '/work/a');
  notifier.changed('changes', 's', '/work/b');
  notifier.changed('changes', 's');
  await new Promise((resolve) => setImmediate(resolve));
  expect(events).toEqual([
    { topic: 'changes', sessionId: 's', root: '/work/a' },
    { topic: 'changes', sessionId: 's', root: '/work/b' },
    { topic: 'changes', sessionId: 's' },
  ]);
});
