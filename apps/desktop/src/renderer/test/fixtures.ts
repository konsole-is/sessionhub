import type { Session } from '@sessionhub/protocol';

export const session = (patch: Partial<Session> = {}): Session => ({
  id: 's1',
  title: 'Add retries',
  cwd: '/work/widgets-api',
  agent: 'claude',
  state: 'idle',
  outside: false,
  parentId: null,
  agentSessionId: null,
  configDir: null,
  transcriptPath: null,
  attention: null,
  needsReopen: false,
  hooksSeen: true,
  workspaces: ['/work/widgets-api'],
  createdAt: 0,
  updatedAt: 0,
  endedAt: null,
  ...patch,
});
