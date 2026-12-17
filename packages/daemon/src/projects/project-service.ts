import type { ParamsOf, PlanChangeResult, Project, ProjectView } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';

/**
 * The projects of this daemon. Each method answers one `projects.*` request. A method that is
 * not built yet fails with the code `unavailable`.
 */
export class ProjectService {
  list(): Project[] {
    return notBuilt();
  }

  get(_projectId: string): ProjectView {
    return notBuilt();
  }

  create(_params: ParamsOf<'projects.create'>): Project {
    return notBuilt();
  }

  changePlan(_params: ParamsOf<'projects.changePlan'>): PlanChangeResult {
    return notBuilt();
  }

  confirmChange(_changeId: string, _reason: string): PlanChangeResult {
    return notBuilt();
  }

  dropChange(_changeId: string): void {
    notBuilt();
  }

  addSession(_projectId: string, _sessionId: string): void {
    notBuilt();
  }

  removeSession(_sessionId: string): void {
    notBuilt();
  }
}

function notBuilt(): never {
  throw new RpcError('projects are not built yet', 'unavailable');
}
