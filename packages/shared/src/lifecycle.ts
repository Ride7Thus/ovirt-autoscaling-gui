// What the UI shows for an instance: the lifecycle state of the service (AWS
// names), plus Failed for status "failed" (the controller replaces it):
//
//   Pending -> [Pending:Wait] -> InService
//   InService -> [InService:TerminationNotice] -> Terminating -> [Terminating:Wait]
//             -> Terminating:Proceed -> (deleted)
//   InService -> [EnteringStandby] -> Standby -> Pending -> InService
//   InService -> [Detaching] -> (left the group)
//
// :Wait states wait for lifecycle hooks; InService:TerminationNotice is the
// warning before the termination (the VM still works until termination_time).
// EnteringStandby and Detaching wait while the load balancer members of the
// instance drain. The phase groups the states for counts: an instance under
// the notice no longer counts towards the desired capacity, so it is
// Terminating there, as a detaching one; Standby ones do not count either.
import type { ApiLifecycleState, Instance } from './types';

export type LifecycleState = ApiLifecycleState | 'Failed';
export type LifecyclePhase = 'Pending' | 'InService' | 'Standby' | 'Terminating' | 'Failed';

export const TERMINATION_NOTICE = 'InService:TerminationNotice';

export function lifecycleState(i: Pick<Instance, 'status' | 'provisioned' | 'lifecycle_state'>): LifecycleState {
  if ((i.status ?? '').toLowerCase() === 'failed') return 'Failed';
  if (i.lifecycle_state) return i.lifecycle_state;
  // a service before 2.0 lifecycle states
  if ((i.status ?? '').toLowerCase() === 'terminating') return 'Terminating';
  return i.provisioned ? 'InService' : 'Pending';
}

export function lifecyclePhase(state: LifecycleState): LifecyclePhase {
  if (state === 'Failed' || state === 'InService') return state;
  if (state.startsWith('Pending')) return 'Pending';
  if (state === 'EnteringStandby' || state === 'Standby') return 'Standby';
  return 'Terminating';
}

/** The instance is leaving or gone: nothing more to terminate or detach. */
export const isLeaving = (i: Pick<Instance, 'status' | 'provisioned' | 'lifecycle_state'>) => lifecyclePhase(lifecycleState(i)) === 'Terminating';

/** In service and serving: what can be detached, set unhealthy or moved to standby. */
export const isServing = (i: Pick<Instance, 'status' | 'provisioned' | 'lifecycle_state'>) => lifecycleState(i) === 'InService';

/** VM name of an instance as the controller makes it: "<naming_template>-<last 6 characters of the row id>". */
export function instanceName(namingTemplate: string, rowId: string): string {
  return `${namingTemplate}-${rowId.slice(-6)}`;
}
