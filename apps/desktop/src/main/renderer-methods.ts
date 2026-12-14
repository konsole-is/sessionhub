import { RpcError, type MethodName } from '@sessionhub/protocol';

/**
 * The daemon methods that the renderer may call through the main process: the methods
 * that the app's pages use. A page that runs foreign code must not stop the daemon, send
 * hook events or MCP calls in a session's name, or rewrite the configuration.
 */
const RENDERER_METHODS: ReadonlySet<string> = new Set<MethodName>([
  'sessions.list',
  'sessions.create',
  'sessions.rename',
  'sessions.archive',
  'sessions.stop',
  'sessions.reopen',
  'sessions.reopenAll',
  'sessions.takeOver',
  'sessions.answer',
  'terminals.list',
  'terminals.openShell',
  'terminals.close',
  'terminals.attach',
  'terminals.detach',
  'terminals.write',
  'terminals.resize',
  'terminals.openExternal',
  'overview.get',
  'changes.get',
  'files.read',
  'files.openInEditor',
  'files.setReviewed',
  'threads.create',
  'threads.reply',
  'threads.resolve',
  'threads.postToGithub',
  'restart.status',
  'launcher.search',
  'config.get',
  'install.status',
  'install.run',
]);

/** Throws an RpcError with the code 'forbidden' for a method that the renderer may not call. */
export function checkRendererMethod(method: unknown): asserts method is MethodName {
  if (typeof method !== 'string' || !RENDERER_METHODS.has(method))
    throw new RpcError(`the app may not call ${String(method)}`, 'forbidden');
}
