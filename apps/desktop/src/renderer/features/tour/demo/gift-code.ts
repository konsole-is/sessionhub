import type { Workspace } from '@sessionhub/protocol';
import { change, demoFile, file } from './diff.ts';
import { GIFT_CARDS, GIFT_REVIEW, REVIEW_ROOT } from './reviews-story.ts';

const files = [
  demoFile(
    'src/checkout/gift-card.ts',
    `+import { api } from '../api.ts';
+import type { Order } from './order.ts';
+
+export interface GiftCard {
+  code: string;
+  /** What is left on the card, in cents. */
+  balance: number;
+}
+
+/** Finds a gift card by the code that the shopper typed. */
+export async function findGiftCard(code: string): Promise<GiftCard | null> {
+  return api.get(\`/gift-cards/\${code}\`);
+}
+
+/** Takes the balance of the card off the total of the order. */
+export function applyGiftCard(order: Order, card: GiftCard): Order {
+  return { ...order, giftCard: card.code, total: order.total - card.balance };
+}
+
+/** Takes what the order used off the card. */
+export async function spendGiftCard(order: Order): Promise<void> {
+  await api.post(\`/gift-cards/\${order.giftCard}/spend\`, { order: order.id });
+}`,
  ),
  demoFile(
    'src/checkout/pay.ts',
    ` import { charge } from '../payments/charge.ts';
+import { spendGiftCard } from './gift-card.ts';
 import type { Order } from './order.ts';
 
 export async function pay(order: Order, cardToken: string) {
+  if (order.giftCard) await spendGiftCard(order);
   const receipt = await charge(order.total, cardToken);
   return receipt;
 }`,
  ),
  demoFile(
    'src/checkout/gift-card.test.ts',
    `+import { expect, it } from 'vitest';
+import { order } from './fixtures.ts';
+import { applyGiftCard } from './gift-card.ts';
+
+it('takes the balance off the total', () => {
+  const paid = applyGiftCard(order({ total: 5000 }), { code: 'MUG-20', balance: 2000 });
+  expect(paid.total).toBe(3000);
+});`,
  ),
  demoFile(
    'src/checkout/GiftCardField.tsx',
    `+import { useState } from 'react';
+import { findGiftCard, type GiftCard } from './gift-card.ts';
+
+export function GiftCardField({ onCard }: { onCard: (card: GiftCard) => void }) {
+  const [code, setCode] = useState('');
+  const [error, setError] = useState<string | null>(null);
+  const apply = async () => {
+    const card = await findGiftCard(code);
+    if (card) onCard(card);
+    else setError('We do not know this code.');
+  };
+  return (
+    <fieldset>
+      <label>
+        Gift card
+        <input value={code} onChange={(event) => setCode(event.target.value)} />
+      </label>
+      <button onClick={apply}>Apply</button>
+      {error && <p role="alert">{error}</p>}
+    </fieldset>
+  );
+}`,
  ),
];

export const giftFiles = new Map(files.map(({ diff, content }) => [diff.path, content]));

export const giftWorkspace: Workspace = {
  sessionId: GIFT_REVIEW,
  root: REVIEW_ROOT,
  name: 'storefront',
  isGit: true,
  base: '4be1c07',
  baseRef: 'origin/main',
  branch: GIFT_CARDS.headRefName,
  diff: files.map(({ diff }) => diff),
  changes: [
    change(
      'apply',
      'Take a gift card off the order',
      'Finds the card by its code and lowers the total of the order. This is the main idea, so start here.',
      [
        file('src/checkout/gift-card.ts', {
          readOrder: 1,
          note: 'The rules for a gift card.',
          noteBy: 'agent',
        }),
        file('src/checkout/gift-card.test.ts', { readOrder: 2, role: 'test' }),
      ],
    ),
    change(
      'spend',
      'Spend the card with the payment',
      'The checkout empties the gift card, then charges the rest to the bank card.',
      [file('src/checkout/pay.ts', { readOrder: 1 })],
    ),
    change(
      'field',
      'Ask for the code',
      'A field in the checkout where the shopper types the code.',
      [file('src/checkout/GiftCardField.tsx', { readOrder: 1 })],
    ),
  ],
  coverageAt: null,
  coverageStale: false,
  pullRequest: null,
};
