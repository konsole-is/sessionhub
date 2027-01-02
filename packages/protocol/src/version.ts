export const VERSION = '0.1.0';

/**
 * What this daemon can do and a daemon of the same version number from before it cannot. The
 * daemon names them in its answer to hello.
 */
export const FEATURES = [
  'archive-keeps-running',
  'changes-summary',
  'changes-folders',
  'agent-models',
  'setup-checks',
  'review-approval',
  'start-steps',
  'project-autopilot',
  'parakeet-ultra',
  'autoreview',
  'clear-ended-reviews',
  'autoreview-own',
  'mute-others',
  'review-target-validation',
] as const;

export type Feature = (typeof FEATURES)[number];
