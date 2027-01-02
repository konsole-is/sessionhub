import type { LauncherEntry } from '@sessionhub/protocol';

export function destination(folder: string, kind: LauncherEntry['kind'] = 'repo'): LauncherEntry {
  const path = '~/projects/' + folder;
  return { name: folder.split('/').at(-1)!, path, detail: path, kind };
}

const workstation = [
  'sessionhub',
  'sessionhub-api',
  'mobile-kit',
  'acme/dashboard',
  'labs/dashboard',
  'accounts',
  'admin-console',
  'analytics',
  'android-client',
  'api-gateway',
  'asset-pipeline',
  'auth-service',
  'billing',
  'catalog',
  'cli',
  'cloud-sync',
  'console',
  'customer-portal',
  'data-export',
  'design-system',
  'desktop-shell',
  'devtools',
  'docs',
  'email-templates',
  'event-store',
  'feature-flags',
  'file-preview',
  'frontend',
  'gateway-worker',
  'identity',
  'importer',
  'infra',
  'ios-client',
  'jobs',
  'landing-page',
  'logging',
  'metrics',
  'notification-service',
  'orders',
  'payments',
  'platform-sdk',
  'preview-server',
  'product-search',
  'reports',
  'runner',
  'sessionhub-docs',
  'status-page',
  'test-fixtures',
  'webhooks',
  'website',
];
const laptop = [
  'storefront',
  'sessionhub',
  'storefront-api',
  'payments',
  'shopping-cart',
  'mobile-kit',
  'receipts',
  'inventory',
  'sessionhub-docs',
];
export const repositories = {
  Workstation: workstation.map((name) => destination(name)),
  Laptop: laptop.map((name) => destination(name)),
};
export type Computer = keyof typeof repositories;

export function repositoryLabel(entry: LauncherEntry) {
  return entry.path.replace(/^~\/projects\//, '');
}
