// What the UI shows for an instance, from the fields of the API v2:
//   status "terminating"                         -> Terminating
//   status "failed"                              -> Failed (the controller replaces it)
//   provisioned                                  -> InService
//   otherwise (VM created, starting, no IP yet)  -> Pending
// A removal requested through the API (termination_requested) and not yet
// started shows as "Terminating requested".
import type { Instance } from './types';

export type LifecycleState = 'Pending' | 'InService' | 'Terminating' | 'Failed';

export function lifecycleState(i: Pick<Instance, 'status' | 'provisioned'>): LifecycleState {
  const s = (i.status ?? '').toLowerCase();
  if (s === 'terminating') return 'Terminating';
  if (s === 'failed') return 'Failed';
  if (i.provisioned) return 'InService';
  return 'Pending';
}

/** VM name of an instance as the controller makes it: "<naming_template>-<last 6 characters of the row id>". */
export function instanceName(namingTemplate: string, rowId: string): string {
  return `${namingTemplate}-${rowId.slice(-6)}`;
}
