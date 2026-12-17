import { RpcError, type MethodName } from '@sessionhub/protocol';

/**
 * The daemon methods that the renderer may call through the main process: the methods
 * that the app's pages use. This blocks the direct paths to daemon.stop, hooks.event,
 * mcp.call and config.set, as defense in depth. It is not the boundary: terminal input
 * already runs code, so the boundary is that the renderer runs no foreign code.
 */
export const RENDERER_METHODS: ReadonlySet<string> = new Set<MethodName>([
  'sessions.list',
  'sessions.create',
  'sessions.rename',
  'sessions.archive',
  'sessions.archiveEnded',
  'sessions.clearDone',
  'sessions.stop',
  'sessions.reopen',
  'sessions.reopenAll',
  'sessions.takeOver',
  'sessions.answer',
  'sessions.choose',
  'sessions.sendPrompt',
  'terminals.list',
  'terminals.openShell',
  'terminals.close',
  'terminals.attach',
  'terminals.detach',
  'terminals.write',
  'terminals.resize',
  'terminals.openExternal',
  'sessions.openInEditor',
  'overview.get',
  'projects.list',
  'projects.get',
  'projects.create',
  'projects.changePlan',
  'projects.addSession',
  'projects.removeSession',
  'worktrees.list',
  'worktrees.openInEditor',
  'worktrees.remove',
  'changes.get',
  'files.read',
  'files.locate',
  'files.openInEditor',
  'files.setReviewed',
  'threads.create',
  'threads.reply',
  'threads.resolve',
  'threads.postToHost',
  'git.get',
  'git.updateDescription',
  'git.reply',
  'git.resolve',
  'git.reviewFix',
  'git.ask',
  'git.markRead',
  'restart.status',
  'launcher.search',
  'repositories.list',
  'reviews.candidates',
  'reviews.start',
  'reviews.get',
  'reviews.readFile',
  'reviews.addDraft',
  'reviews.updateComment',
  'reviews.propose',
  'reviews.submit',
  'config.get',
  'install.status',
  'install.run',
]);

/** Throws an RpcError with the code 'forbidden' for a method that the renderer may not call. */
export function checkRendererMethod(method: unknown): asserts method is MethodName {
  if (typeof method !== 'string' || !RENDERER_METHODS.has(method))
    throw new RpcError(`the app may not call ${String(method)}`, 'forbidden');
}
