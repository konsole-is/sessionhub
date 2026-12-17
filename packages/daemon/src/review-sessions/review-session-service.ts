import type { ParamsOf, ResultOf } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';

/**
 * The review sessions: one session per pull request that the owner reviews. Each method
 * answers one `reviews.*` request. Until the review sessions are built, each fails with the
 * code `unavailable`.
 */
export class ReviewSessionService {
  candidates(): Promise<ResultOf<'reviews.candidates'>> {
    return notBuilt();
  }

  start(_params: ParamsOf<'reviews.start'>): Promise<ResultOf<'reviews.start'>> {
    return notBuilt();
  }

  get(_sessionId: string): Promise<ResultOf<'reviews.get'>> {
    return notBuilt();
  }

  readFile(
    _sessionId: string,
    _path: string,
    _side: 'head' | 'base' = 'head',
  ): Promise<ResultOf<'reviews.readFile'>> {
    return notBuilt();
  }

  addDraft(_params: ParamsOf<'reviews.addDraft'>): Promise<ResultOf<'reviews.addDraft'>> {
    return notBuilt();
  }

  updateComment(
    _params: ParamsOf<'reviews.updateComment'>,
  ): Promise<ResultOf<'reviews.updateComment'>> {
    return notBuilt();
  }

  propose(_sessionId: string): Promise<ResultOf<'reviews.propose'>> {
    return notBuilt();
  }

  submit(_params: ParamsOf<'reviews.submit'>): Promise<ResultOf<'reviews.submit'>> {
    return notBuilt();
  }
}

function notBuilt(): Promise<never> {
  return Promise.reject(new RpcError('reviews are not built yet', 'unavailable'));
}
