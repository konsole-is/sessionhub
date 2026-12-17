import type { ParamsOf, RepositoryRow, ResultOf } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { remoteUrl } from '../git/git.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import { reviewCandidates } from './candidates.ts';

export interface ReviewSessionDeps {
  hosts: HostRegistry;
  /** The main checkouts of `repositories.list`. */
  repositories: () => Promise<RepositoryRow[]>;
}

/**
 * The review sessions: one session per pull request that the owner reviews. Each method
 * answers one `reviews.*` request. A method that is not built yet fails with the code
 * `unavailable`.
 */
export class ReviewSessionService {
  private readonly deps: ReviewSessionDeps;

  constructor(deps: ReviewSessionDeps) {
    this.deps = deps;
  }

  async candidates(): Promise<ResultOf<'reviews.candidates'>> {
    const host = this.deps.hosts.get('github');
    if (!host)
      return { repositories: [], pullRequests: [], error: 'sessionhub cannot reach GitHub.' };
    return reviewCandidates(host, await this.deps.repositories(), remoteUrl);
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
