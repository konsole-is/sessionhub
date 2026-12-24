import type { Change, ChangeFile, Workspace } from '@sessionhub/protocol';
import { demoFile } from './diff.ts';
import { CART, PULL_REQUEST, STOREFRONT } from './story.ts';

const files = [
  demoFile(
    'src/cart/merge-carts.ts',
    `+import type { Cart, CartLine } from './cart.ts';
+
+/** Merges the cart of a guest into the cart of the account. */
+export function mergeCarts(account: Cart, guest: Cart): Cart {
+  const lines = new Map(account.lines.map((line) => [line.sku, line]));
+  for (const line of guest.lines) {
+    const saved = lines.get(line.sku);
+    lines.set(line.sku, saved ? addQuantity(saved, line) : line);
+  }
+  return { ...account, lines: [...lines.values()] };
+}
+
+function addQuantity(saved: CartLine, line: CartLine): CartLine {
+  const quantity = saved.quantity + line.quantity;
+  // The checkout refuses more than the stock that is left.
+  return { ...saved, quantity: Math.min(quantity, saved.stock) };
+}`,
  ),
  demoFile(
    'src/account/sign-in.ts',
    ` import { loadCart, saveCart } from '../cart/store.ts';
+import { guestCart } from '../cart/guest-cart.ts';
+import { mergeCarts } from '../cart/merge-carts.ts';
 import { startSession } from './session.ts';
 
 export async function signIn(email: string, code: string) {
   const account = await startSession(email, code);
-  await saveCart(await loadCart(account.id));
+  const cart = mergeCarts(await loadCart(account.id), guestCart.read());
+  await saveCart(cart);
+  guestCart.clear();
   return account;
 }`,
  ),
  demoFile(
    'src/cart/merge-carts.test.ts',
    `+import { expect, it } from 'vitest';
+import { mergeCarts } from './merge-carts.ts';
+import { cart } from './fixtures.ts';
+
+it('adds up the quantities of the same product', () => {
+  const merged = mergeCarts(cart({ mug: 1 }), cart({ mug: 2 }));
+  expect(merged.lines[0]?.quantity).toBe(3);
+});
+
+it('stops at the stock that is left', () => {
+  const merged = mergeCarts(cart({ mug: 4 }), cart({ mug: 9 }));
+  expect(merged.lines[0]?.quantity).toBe(10);
+});`,
  ),
  demoFile(
    'src/cart/guest-cart.ts',
    ` import type { Cart } from './cart.ts';
 
 const KEY = 'cart';
 const empty: Cart = { lines: [] };
 
 export const guestCart = {
   read(): Cart {
-    return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') ?? empty;
+    return JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? empty;
   },
   write(cart: Cart) {
-    sessionStorage.setItem(KEY, JSON.stringify(cart));
+    localStorage.setItem(KEY, JSON.stringify(cart));
   },
   clear() {
-    sessionStorage.removeItem(KEY);
+    localStorage.removeItem(KEY);
   },
 };`,
  ),
];

/** The content of each changed file, by its path. */
export const cartFiles = new Map(files.map(({ diff, content }) => [diff.path, content]));

const file = (path: string, patch: Partial<ChangeFile> = {}): ChangeFile => ({
  path,
  role: 'core',
  foldReason: null,
  readOrder: null,
  note: null,
  noteBy: null,
  tests: [],
  uncovered: null,
  reviewed: false,
  ...patch,
});

const change = (id: string, title: string, summary: string, files: ChangeFile[]): Change => ({
  id,
  title,
  summary,
  kind: 'explained',
  tooBig: false,
  files,
});

export const cartWorkspace: Workspace = {
  sessionId: CART,
  root: STOREFRONT,
  name: 'storefront',
  isGit: true,
  base: '4be1c07',
  baseRef: 'origin/main',
  branch: 'fix/keep-cart-after-sign-in',
  diff: files.map(({ diff }) => diff),
  changes: [
    change(
      'merge',
      'Merge the two carts at sign-in',
      'The account cart replaced the cart of the guest. Both carts now merge, and the quantities of the same product add up.',
      [
        file('src/cart/merge-carts.ts', {
          readOrder: 1,
          note: 'The idea of the change. Start here.',
          noteBy: 'agent',
          tests: [
            {
              testPath: 'src/cart/merge-carts.test.ts',
              notes: [
                { line: 5, text: 'Adds up the quantities of the same product.' },
                { line: 10, text: 'Stops at the stock that is left.' },
              ],
              check: 'confirmed',
              checkedAt: Date.now(),
            },
          ],
        }),
        file('src/account/sign-in.ts', { readOrder: 2 }),
        file('src/cart/merge-carts.test.ts', { readOrder: 3, role: 'test' }),
      ],
    ),
    change(
      'keep',
      'Keep the cart of a guest',
      'The browser forgot the cart of a guest when it closed. The cart now stays in the browser.',
      [file('src/cart/guest-cart.ts', { readOrder: 1 })],
    ),
  ],
  coverageAt: null,
  coverageStale: false,
  pullRequest: {
    number: 214,
    url: PULL_REQUEST.url,
    state: 'open',
    title: 'Keep the cart after sign-in',
  },
};
