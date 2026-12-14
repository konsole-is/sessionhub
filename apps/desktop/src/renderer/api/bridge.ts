import type { MethodName, ParamsOf, ResultOf } from '@sessionhub/protocol';
import type { Bridge } from '../../shared/bridge.ts';

declare global {
  interface Window {
    sessionhub: Bridge | undefined;
  }
}

export function bridge(): Bridge {
  return window.sessionhub!;
}

export function request<M extends MethodName>(
  method: M,
  params: ParamsOf<M>,
): Promise<ResultOf<M>> {
  return bridge().request(method, params);
}
