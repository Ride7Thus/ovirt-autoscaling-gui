// Scenarios of the mock: the data a fresh session starts with.
//   default  four groups (metrics, manual, Kubernetes, one being deleted),
//            instances in every state, policies, three cluster profiles,
//            five launch templates (one unused, with sysprep)
//   empty    no groups, profiles and launch templates (the engine has templates)
//   dwh      default with the DWH metrics source (policies of 2 minutes at least)
//   standby  default on a controller that is not the leader
import { instanceName, type ClusterProfile, type Group, type Instance, type LaunchTemplate, type LaunchTemplateData, type Policy } from '@asg-ui/shared';
import { addLaunchTemplate, addVersion, initKind } from './launch';
import type { EngineTemplateRec, EngineVmRec, Session } from './state';

export const SCENARIOS = ['default', 'empty', 'dwh', 'standby'] as const;
export type Scenario = (typeof SCENARIOS)[number];

type TemplateExtra = Pick<EngineTemplateRec, 'os' | 'diskGb' | 'init'>;

function template(s: Session, name: string, cluster: string, cpus: number, memoryMiB: number, extra: TemplateExtra, versionNumber = 1, versionName: string | null = null, id = s.uuid()) {
  s.templates.set(id, { id, name, cluster, cpus, memoryMiB, versionNumber, versionName, ...extra });
  return id;
}

/** What the engine has besides VMs and templates: clusters, hosts, networks, profiles, affinity. */
function engineCatalog(s: Session) {
  for (const name of ['Production', 'Staging']) s.addEngine('clusters', { name });
  for (const [name, cluster] of [
    ['host-01', 'Production'],
    ['host-02', 'Production'],
    ['host-03', 'Production'],
    ['host-04', 'Staging'],
  ]) {
    s.addEngine('hosts', { name, cluster });
  }
  // the instance types every engine has
  for (const [name, cpus, memoryMiB] of [
    ['Tiny', 1, 512],
    ['Small', 1, 2048],
    ['Medium', 2, 4096],
    ['Large', 2, 8192],
    ['XLarge', 4, 16384],
  ] as const) {
    s.addEngine('instanceTypes', { name, cpus, memoryMiB });
  }
  for (const [name, network] of [
    ['ovirtmgmt', 'ovirtmgmt'],
    ['frontend', 'prod-frontend'],
    ['backend', 'prod-backend'],
    ['staging', 'staging-net'],
  ]) {
    s.addEngine('networks', { name: network });
    s.addEngine('vnicProfiles', { name, network });
  }
  for (const [name, cluster] of [
    ['Production', 'Production'],
    ['prod-limited', 'Production'],
    ['Staging', 'Staging'],
  ]) {
    s.addEngine('cpuProfiles', { name, cluster });
  }
  for (const [name, cluster] of [
    ['web-spread', 'Production'],
    ['batch-pack', 'Production'],
    ['k8s-spread', 'Staging'],
  ]) {
    s.addEngine('affinityGroups', { name, cluster });
  }
  for (const name of ['ssd', 'gpu', 'rack-a']) s.addEngine('affinityLabels', { name });
}

/** Seed timestamps of launch templates: days before the clock of the session starts (2026-12-20). */
const day = (d: number, hour = 10) => `2026-12-${String(d).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`;

/** The next version of a seed launch template: the data of its latest version with changes. */
function nextVersion(s: Session, t: LaunchTemplate, changes: Partial<LaunchTemplateData>, at: string) {
  const latest = s.launchVersions.get(t.id)!.get(t.latest_version)!;
  const { id: _id, launch_template_id: _t, version_number: _n, init_kind: _k, created_at: _c, warnings: _w, ...data } = structuredClone(latest);
  const full = { ...data, ...changes } as Required<LaunchTemplateData>;
  const tpl = s.templates.get(full.template_id)!;
  addVersion(s, t, full, tpl.init || full.initialization ? initKind(tpl.os) : null, at);
}

const WEB_INIT = '#cloud-config\npackages:\n  - nginx\n';
const WEB_INIT_V3 = `${WEB_INIT}runcmd:\n  - echo "{{ vm_name }} in {{ group }}" > /usr/share/nginx/html/whoami\n  - systemctl enable --now nginx\n`;
const K8S_INIT = JSON.stringify(
  { ignition: { version: '3.4.0' }, storage: { files: [{ path: '/etc/node-role', contents: { source: 'data:,{{ tags.kubernetes.io/role }}' } }] } },
  null,
  2,
);
const IIS_INIT = '<unattend xmlns="urn:schemas-microsoft-com:unattend">\n  <settings pass="specialize"/>\n</unattend>\n';

function profile(s: Session, cpu_max: number, ram_max: number): string {
  const at = s.now();
  const p: ClusterProfile = { cpu_max, ram_max, id: s.uuid(), created_at: at, updated_at: at };
  s.profiles.set(p.id, p);
  return p.id;
}

type GroupSeed = Omit<Group, 'id' | 'created_at' | 'updated_at' | 'marked_for_deletion' | 'soft_scale_down_enabled' | 'kubernetes_node' | 'tags'> &
  Partial<Pick<Group, 'marked_for_deletion' | 'soft_scale_down_enabled' | 'kubernetes_node' | 'tags'>>;

function group(s: Session, g: GroupSeed): Group {
  const at = s.now(30);
  const full: Group = {
    tags: {},
    soft_scale_down_enabled: true,
    kubernetes_node: false,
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

function instance(s: Session, g: Group, version: number, state: State, cluster: string, host: string | undefined) {
  const at = s.now(7);
  const rowId = s.uuid();
  const vmId = s.uuid();
  const status = { 'in-service': 'up', pending: 'image_locked', failed: 'failed', drain: 'terminating', immediate: 'terminating' }[state];
  const i: Instance = {
    instance_id: vmId,
    status,
    provisioned: state === 'in-service' || state === 'drain' || state === 'immediate',
    autoscaling_group_id: g.id,
    launch_template_id: g.launch_template_id,
    launch_template_version: version,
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
  const rhel = { os: 'rhel_9x64', diskGb: 20 };
  const web = template(s, 'web-template', 'Production', 2, 4096, { ...rhel, init: { custom_script: '#cloud-config\npackage_upgrade: true\n' } });
  const worker = template(s, 'batch-worker', 'Production', 4, 8192, { ...rhel, diskGb: 40 });
  const coreos = { os: 'rhcos_x64', diskGb: 120, init: { custom_script: '{"ignition": {"version": "3.4.0"}}' } };
  template(s, 'k8s-node', 'Staging', 4, 16384, coreos);
  const k8s2 = template(s, 'k8s-node', 'Staging', 4, 16384, coreos, 2, 'kernel-6.12');
  for (const [name, cluster] of [
    ['db-01', 'Production'],
    ['monitoring', 'Staging'],
  ]) {
    const id = s.uuid();
    s.vms.set(id, { id, name, status: 'up', cluster, host: 'host-01' });
  }
  const win = template(s, 'win2022-iis', 'Production', 4, 8192, { os: 'windows_2022', diskGb: 60, init: null }, 1, null, s.uuid2());
  engineCatalog(s);
  if (scenario === 'empty') return;
  if (scenario === 'dwh') s.metricsSource = 'dwh';
  if (scenario === 'standby') s.controller = { healthy: true, leader: false };

  const eng = (kind: Parameters<Session['engineId']>[0], name: string) => s.engineId(kind, name)!;
  const webLt = addLaunchTemplate(
    s,
    'web-frontend',
    'Web tier: nginx on RHEL 9',
    {
      template_id: web,
      description: 'First version',
      vnic_profiles: [{ nic: 'nic1', vnic_profile_id: eng('vnicProfiles', 'frontend') }],
      initialization: { custom_script: WEB_INIT, timezone: 'Europe/Berlin' },
      tags: { tier: 'web' },
    },
    day(10),
  );
  nextVersion(s, webLt, { description: 'More memory, spread over hosts', cpu: 4, memory_gb: 8, disk_size_gb: 30, placement: { affinity: 'migratable', affinity_group_ids: [eng('affinityGroups', 'web-spread')] } }, day(14));
  nextVersion(s, webLt, { description: 'whoami page', initialization: { custom_script: WEB_INIT_V3, timezone: 'Europe/Berlin' }, cpu_profile_id: eng('cpuProfiles', 'prod-limited') }, day(18, 16));
  webLt.default_version = 2;
  const batchLt = addLaunchTemplate(s, 'batch-workers', 'Created from the 1.x group batch-workers', { template_id: worker, cpu: 8, memory_gb: 16 }, day(11));
  nextVersion(s, batchLt, { description: 'Instance type XLarge', cpu: null, memory_gb: null, instance_type_id: eng('instanceTypes', 'XLarge') }, day(17));
  const k8sLt = addLaunchTemplate(
    s,
    'k8s-node',
    'Kubernetes workers on RHCOS',
    {
      template_id: k8s2,
      cluster_id: eng('clusters', 'Staging'),
      vnic_profiles: [{ nic: 'nic1', vnic_profile_id: eng('vnicProfiles', 'staging') }],
      custom_properties: [{ name: 'hugepages', value: '2048' }],
      initialization: { custom_script: K8S_INIT },
      placement: { affinity_group_ids: [eng('affinityGroups', 'k8s-spread')], affinity_label_ids: [eng('affinityLabels', 'ssd')] },
      tags: { 'kubernetes.io/role': 'worker' },
    },
    day(12),
  );
  const legacyLt = addLaunchTemplate(s, 'legacy-api', null, { template_id: web, description: 'Created from the 1.x group legacy-api' }, day(9));
  addLaunchTemplate(
    s,
    'windows-iis',
    'IIS on Windows Server 2022 (not used yet)',
    { template_id: win, memory_gb: 16, initialization: { custom_script: IIS_INIT, timezone: 'W. Europe Standard Time' }, placement: { affinity: 'pinned', host_ids: [eng('hosts', 'host-02')] } },
    day(19),
  );

  const large = profile(s, 64, 256);
  const small = profile(s, 16, 64);
  profile(s, 8, 16);

  const webGroup = group(s, {
    name: 'web-frontend',
    launch_template_id: webLt.id,
    launch_template_version: '$Default',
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
    launch_template_id: batchLt.id,
    launch_template_version: '1',
    cluster_configuration_profile_id: large,
    min_size: 0,
    max_size: 20,
    desired_capacity: 4,
    naming_template: 'batch',
    scaling_mode: 'manual',
    soft_scale_down_enabled: false,
  });
  const k8s = group(s, {
    name: 'k8s-workers',
    launch_template_id: k8sLt.id,
    launch_template_version: '$Latest',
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
    launch_template_id: legacyLt.id,
    launch_template_version: '$Default',
    cluster_configuration_profile_id: small,
    min_size: 0,
    max_size: 2,
    desired_capacity: 0,
    naming_template: 'legacy',
    scaling_mode: 'manual',
    marked_for_deletion: true,
  });
  s.cooldown.add(webGroup.id);

  // one web VM still runs the first version
  instance(s, webGroup, 1, 'in-service', 'Production', 'host-01');
  instance(s, webGroup, 2, 'in-service', 'Production', 'host-02');
  instance(s, webGroup, 2, 'in-service', 'Production', 'host-03');
  instance(s, batch, 1, 'in-service', 'Production', 'host-02');
  instance(s, batch, 1, 'in-service', 'Production', 'host-03');
  instance(s, batch, 1, 'pending', 'Production', undefined);
  instance(s, batch, 1, 'failed', 'Production', undefined);
  instance(s, k8s, 1, 'in-service', 'Staging', 'host-04');
  instance(s, k8s, 1, 'in-service', 'Staging', 'host-04');
  instance(s, k8s, 1, 'drain', 'Staging', 'host-04');
  instance(s, legacy, 1, 'immediate', 'Production', 'host-01');

  policy(s, webGroup, { metric_name: 'cpu', comparison_operator: '>', threshold: 75, evaluation_period: 5, adjustment_value: 2 });
  policy(s, webGroup, { metric_name: 'cpu', comparison_operator: '<', threshold: 25, evaluation_period: 10, adjustment_value: 1 });
  policy(s, webGroup, { metric_name: 'ram', comparison_operator: '>=', threshold: 85, evaluation_period: 5, adjustment_value: 1 });
  policy(s, k8s, { metric_name: 'cpu_requests', comparison_operator: '>=', threshold: 80, evaluation_period: 3, adjustment_value: 1 });
  policy(s, k8s, { metric_name: 'ram_requests', comparison_operator: '<', threshold: 30, evaluation_period: 15, adjustment_value: 1 });
}
