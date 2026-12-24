import { RpcError, type MethodName, type ParamsOf, type ResultOf } from '@sessionhub/protocol';
import type { Bridge } from '../../shared/bridge.ts';

declare global {
  interface Window {
    sessionhub: Bridge | undefined;
  }
}

let replaced: Bridge | undefined;

/** The bridge that the app uses: the one of `setBridge`, else the live one. */
export function bridge(): Bridge {
  return replaced ?? window.sessionhub!;
}

/** Replaces the live bridge for the life of the page. A page cannot change `window.sessionhub`. */
export function setBridge(next: Bridge): void {
  replaced = next;
}

/**
 * Calls a daemon method. A failure rejects with an Error, an RpcError with the daemon's
 * code when the daemon refused the call.
 */
export async function request<M extends MethodName>(
  method: M,
  params: ParamsOf<M>,
): Promise<ResultOf<M>> {
  try {
    return await bridge().request(method, params);
  } catch (failure) {
    throw asError(failure);
  }
}

/** The bridge rejects with `{ message, code }`: an Error crosses it with its message only. */
function asError(failure: unknown): unknown {
  if (failure instanceof Error || typeof failure !== 'object' || failure === null) return failure;
  const { message, code } = failure as { message?: unknown; code?: unknown };
  if (typeof message !== 'string') return failure;
  return new RpcError(message, typeof code === 'string' ? code : undefined);
}
