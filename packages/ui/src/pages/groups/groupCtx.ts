// What the group pages show next to a group: instances by lifecycle state,
// the launch template and the cluster profile.
import { useMemo } from 'react';
import { lifecyclePhase, lifecycleState, type Group, type Instance, type LifecyclePhase } from '@asg-ui/shared';
import { indexBy, useInstances, useLaunchTemplates, useProfiles } from '../../app/data';

/** Instances by phase: an instance under the termination notice is Terminating (it no longer counts). */
export type Counts = Record<LifecyclePhase, number>;

const phaseOf = (i: Instance) => lifecyclePhase(lifecycleState(i));

export function countByState(instances: Instance[] | undefined, groupId?: string): Counts {
  const c: Counts = { InService: 0, Pending: 0, Terminating: 0, Failed: 0 };
  for (const i of instances ?? []) if (!groupId || i.autoscaling_group_id === groupId) c[phaseOf(i)]++;
  return c;
}

export function useGroupContext() {
  const instances = useInstances();
  const launchTemplates = useLaunchTemplates();
  const profiles = useProfiles();
  return useMemo(() => {
    const counts = new Map<string, Counts>();
    for (const i of instances.data ?? []) {
      if (!i.autoscaling_group_id) continue;
      const c = counts.get(i.autoscaling_group_id) ?? { InService: 0, Pending: 0, Terminating: 0, Failed: 0 };
      c[phaseOf(i)]++;
      counts.set(i.autoscaling_group_id, c);
    }
    return {
      instances,
      launchTemplates,
      launchTemplateById: indexBy(launchTemplates.data),
      profiles,
      profileById: indexBy(profiles.data),
      counts: (g: Group): Counts => counts.get(g.id) ?? { InService: 0, Pending: 0, Terminating: 0, Failed: 0 },
    };
  }, [instances, launchTemplates, profiles]);
}
