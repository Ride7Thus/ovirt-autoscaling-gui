// Scenarios of the mock: the data a fresh session starts with.
//   default  four groups (metrics, manual, Kubernetes, one being deleted),
//            instances in every state, policies, three cluster profiles
//   empty    no groups and no profiles (templates exist)
//   dwh      default with the DWH metrics source (policies of 2 minutes at least)
//   standby  default on a controller that is not the leader
import { instanceName, type ClusterProfile, type Group, type Instance, type Policy } from '@asg-ui/shared';
import type { EngineVmRec, Session } from './state';

export const SCENARIOS = ['default', 'empty', 'dwh', 'standby'] as const;
export type Scenario = (typeof SCENARIOS)[number];

function template(s: Session, name: string, cluster: string, cpus: number, memoryMiB: number, versionNumber = 1, versionName: string | null = null) {
  const id = s.uuid();
  s.templates.set(id, { id, name, cluster, cpus, memoryMiB, versionNumber, versionName });
  return id;
}

function profile(s: Session, cpu_max: number, ram_max: number): string {
  const at = s.now();
  const p: ClusterProfile = { cpu_max, ram_max, id: s.uuid(), created_at: at, updated_at: at };
  s.profiles.set(p.id, p);
  return p.id;
}

type GroupSeed = Omit<Group, 'id' | 'created_at' | 'updated_at' | 'marked_for_deletion' | 'soft_scale_down_enabled' | 'kubernetes_node' | 'vm_cpu' | 'vm_ram' | 'tags'> &
  Partial<Pick<Group, 'marked_for_deletion' | 'soft_scale_down_enabled' | 'kubernetes_node' | 'vm_cpu' | 'vm_ram' | 'tags'>>;

function group(s: Session, g: GroupSeed): Group {
  const at = s.now(30);
  const full: Group = {
    tags: {},
    soft_scale_down_enabled: true,
    kubernetes_node: false,
    vm_cpu: null,
    vm_ram: null,
    marked_for_deletion: false,
    ...g,
    id: s.uuid(),
    created_at: at,
    updated_at: at,
  };
  s.groups.set(full.id, full);
  return full;
}

type State = 'in-service' | 'pending' | 'failed' | 'drain' | 'immediate';

function instance(s: Session, g: Group, state: State, cluster: string, host: string | undefined) {
  const at = s.now(7);
  const rowId = s.uuid();
  const vmId = s.uuid();
  const status = { 'in-service': 'up', pending: 'image_locked', failed: 'failed', drain: 'terminating', immediate: 'terminating' }[state];
  const i: Instance = {
    instance_id: vmId,
    status,
    provisioned: state === 'in-service' || state === 'drain' || state === 'immediate',
    autoscaling_group_id: g.id,
    id: rowId,
    provisioned_at: state === 'pending' || state === 'failed' ? null : s.now(3),
    termination_requested: state === 'drain' ? 'drain' : state === 'immediate' ? 'immediate' : null,
    created_at: at,
    updated_at: s.now(),
  };
  s.instances.set(vmId, i);
  const vmStatus: EngineVmRec['status'] = state === 'pending' ? 'image_locked' : state === 'failed' ? 'down' : 'up';
  s.vms.set(vmId, { id: vmId, name: instanceName(g.naming_template, rowId), status: vmStatus, cluster, host: vmStatus === 'up' ? host : undefined });
}

function policy(s: Session, g: Group, p: Pick<Policy, 'metric_name' | 'comparison_operator' | 'threshold' | 'evaluation_period' | 'adjustment_value'>) {
  const at = s.now();
  const full: Policy = { ...p, id: s.uuid(), autoscaling_group_id: g.id, created_at: at, updated_at: at };
  s.policies.set(full.id, full);
}

export function seed(s: Session, scenario: string) {
  const web = template(s, 'web-template', 'Production', 2, 4096);
  const worker = template(s, 'batch-worker', 'Production', 4, 8192);
  template(s, 'k8s-node', 'Staging', 4, 16384);
  const k8s2 = template(s, 'k8s-node', 'Staging', 4, 16384, 2, 'kernel-6.12');
  for (const [name, cluster] of [
    ['db-01', 'Production'],
    ['monitoring', 'Staging'],
  ]) {
    const id = s.uuid();
    s.vms.set(id, { id, name, status: 'up', cluster, host: 'host-01' });
  }
  if (scenario === 'empty') return;
  if (scenario === 'dwh') s.metricsSource = 'dwh';
  if (scenario === 'standby') s.controller = { healthy: true, leader: false };

  const large = profile(s, 64, 256);
  const small = profile(s, 16, 64);
  profile(s, 8, 16);

  const webGroup = group(s, {
    name: 'web-frontend',
    template_id: web,
    cluster_configuration_profile_id: large,
    min_size: 2,
    max_size: 10,
    desired_capacity: 3,
    naming_template: 'web',
    scaling_mode: 'metrics',
    tags: { team: 'web', env: 'prod' },
  });
  const batch = group(s, {
    name: 'batch-workers',
    template_id: worker,
    cluster_configuration_profile_id: large,
    min_size: 0,
    max_size: 20,
    desired_capacity: 4,
    naming_template: 'batch',
    scaling_mode: 'manual',
    vm_cpu: 8,
    vm_ram: 16,
    soft_scale_down_enabled: false,
  });
  const k8s = group(s, {
    name: 'k8s-workers',
    template_id: k8s2,
    cluster_configuration_profile_id: small,
    min_size: 1,
    max_size: 6,
    desired_capacity: 2,
    naming_template: 'k8s-wrk',
    scaling_mode: 'metrics',
    kubernetes_node: true,
    tags: { 'kubernetes.io/cluster': 'staging' },
  });
  const legacy = group(s, {
    name: 'legacy-api',
    template_id: web,
    cluster_configuration_profile_id: small,
    min_size: 0,
    max_size: 2,
    desired_capacity: 0,
    naming_template: 'legacy',
    scaling_mode: 'manual',
    marked_for_deletion: true,
  });
  s.cooldown.add(webGroup.id);

  instance(s, webGroup, 'in-service', 'Production', 'host-01');
  instance(s, webGroup, 'in-service', 'Production', 'host-02');
  instance(s, webGroup, 'in-service', 'Production', 'host-03');
  instance(s, batch, 'in-service', 'Production', 'host-02');
  instance(s, batch, 'in-service', 'Production', 'host-03');
  instance(s, batch, 'pending', 'Production', undefined);
  instance(s, batch, 'failed', 'Production', undefined);
  instance(s, k8s, 'in-service', 'Staging', 'host-04');
  instance(s, k8s, 'in-service', 'Staging', 'host-04');
  instance(s, k8s, 'drain', 'Staging', 'host-04');
  instance(s, legacy, 'immediate', 'Production', 'host-01');

  policy(s, webGroup, { metric_name: 'cpu', comparison_operator: '>', threshold: 75, evaluation_period: 5, adjustment_value: 2 });
  policy(s, webGroup, { metric_name: 'cpu', comparison_operator: '<', threshold: 25, evaluation_period: 10, adjustment_value: 1 });
  policy(s, webGroup, { metric_name: 'ram', comparison_operator: '>=', threshold: 85, evaluation_period: 5, adjustment_value: 1 });
  policy(s, k8s, { metric_name: 'cpu_requests', comparison_operator: '>=', threshold: 80, evaluation_period: 3, adjustment_value: 1 });
  policy(s, k8s, { metric_name: 'ram_requests', comparison_operator: '<', threshold: 30, evaluation_period: 15, adjustment_value: 1 });
}
