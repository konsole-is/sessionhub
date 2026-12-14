import type { Thread } from '@sessionhub/protocol';

/** One empty list for every file or line without threads, so props compare equal between renders. */
export const noThreads: Thread[] = [];

/** A map key for a file of a workspace. */
export const fileKey = (root: string, path: string) => `${root}\0${path}`;
