// Scenarios of the mock: the data a fresh session starts with.
//   default  five groups (metrics, manual, Kubernetes workers whose client
//            drains them in a hook, one being deleted, one
//            behind a load balancer), instances in every lifecycle state (one
//            under the termination notice, one protected from scale in, one
//            unhealthy and its replacement, one in standby), policies, three
//            cluster profiles, five launch templates (one unused, with sysprep),
//            lifecycle hooks with open actions, four notification targets
//            (one unreachable), group notifications, activities, two load
//            balancers of ovirt-provider-ovn with four pools, instance
//            refreshes (one in progress on web-frontend, its VM of version 1
//            to be replaced; history), a maximum instance lifetime
//   empty    no groups, profiles, launch templates, targets and load balancers
//            (the engine has templates)
//   dwh      default with the DWH metrics source (policies of 2 minutes at least)
//   standby  default on a controller that is not the leader
//   admin-user  default with the service working in the engine as admin@internal
//   affinity    default and k8s-masters: a hard "on different hosts" rule in a cluster of one
//            host, so its second VM waits for a host
//   managed  default and what other services made for themselves: two groups of a Kubernetes
//            cluster (one below its desired capacity) with their launch template and
//            notification target, and the group of a load balancer
//   balancers  default with ovirt-loadbalancing-provider: application load balancers can be
//            made, with three certificates (one managed by Kubernetes), and two groups have a
//            load balancer of their own: shop an application one, dns a network one in error
import {
  instanceName,
  type ClusterProfile,
  type Group,
  type GroupNotification,
  type Instance,
  type InstanceRefresh,
  type LaunchTemplate,
  type LaunchTemplateData,
  type LifecycleHook,
  type NotificationTarget,
  type Operator,
  type Policy,
} from '@asg-ui/shared';
import { reconcileAffinity } from './affinity';
import { addMember } from './balancing';
import { reconcileBalancer } from './groupBalancers';
import { addLaunchTemplate, addVersion, initKind } from './launch';
import { addActivity, addTarget, LAUNCHING, startAction, TERMINATING } from './lifecycle';
import { reconcileNetworks } from './networks';
import type { EngineTemplateRec, EngineVmRec, Session } from './state';

export const SCENARIOS = ['default', 'empty', 'dwh', 'standby', 'admin-user', 'affinity', 'managed', 'balancers'] as const;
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
  // ovirtmgmt is attached to every cluster and not external, the rest are networks of
  // ovirt-provider-ovn on one cluster
  for (const [name, network, cluster] of [
    ['ovirtmgmt', 'ovirtmgmt', null],
    ['frontend', 'prod-frontend', 'Production'],
    ['backend', 'prod-backend', 'Production'],
    ['staging', 'staging-net', 'Staging'],
  ]) {
    s.addEngine('networks', { name: network!, ...(cluster ? { external: true, clusters: [cluster] } : {}) });
    s.addEngine('vnicProfiles', { name: name!, network: network! });
  }
  for (const [name, cluster] of [
    ['Production', 'Production'],
    ['prod-limited', 'Production'],
    ['Staging', 'Staging'],
  ]) {
    s.addEngine('cpuProfiles', { name, cluster });
  }
  for (const [name, cluster, rule, enforcing] of [
    ['web-spread', 'Production', 'spread', true],
    ['batch-pack', 'Production', 'together', false],
    ['k8s-spread', 'Staging', 'spread', false],
  ] as const) {
    s.addEngine('affinityGroups', { name, cluster, rule, enforcing });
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
const WEB_KEYS = [
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleExample admin@example.com',
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAnotherAnotherAnotherAnotherAnotherAnoth ci@example.com',
].join('\n');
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

type GroupSeed = Omit<Group, 'id' | 'created_at' | 'updated_at' | 'marked_for_deletion' | 'soft_scale_down_enabled' | 'tags'> &
  Partial<Pick<Group, 'marked_for_deletion' | 'soft_scale_down_enabled' | 'tags'>>;

function group(s: Session, g: GroupSeed, ids?: { id: string; at: string }): Group {
  const at = ids?.at ?? s.now(30);
  const full: Group = {
    tags: {},
    soft_scale_down_enabled: true,
    marked_for_deletion: false,
    termination_notice_seconds: 120,
    new_instances_protected_from_scale_in: false,
    health_check_type: 'ovirt',
    health_check_grace_period: 300,
    instance_maintenance_policy: null,
    max_instance_lifetime: null,
    network_interfaces: [],
    affinity: null,
    suspended_processes: [],
    ...g,
    id: ids?.id ?? s.uuid(),
    created_at: at,
    updated_at: at,
  };
  s.groups.set(full.id, full);
  return full;
}

type State = 'in-service' | 'pending' | 'failed' | 'drain' | 'immediate';

const LIFECYCLE: Record<State, Instance['lifecycle_state']> = {
  'in-service': 'InService',
  pending: 'Pending',
  failed: 'Pending',
  drain: 'Terminating',
  immediate: 'Terminating:Proceed',
};

function instance(s: Session, g: Group, version: number, state: State, cluster: string, host: string | undefined, ids?: () => string): Instance {
  const at = s.now(7);
  const rowId = (ids ?? (() => s.uuid()))();
  const vmId = (ids ?? (() => s.uuid()))();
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
    lifecycle_state: LIFECYCLE[state],
    protected_from_scale_in: false,
    termination_time: null,
    health_status: 'Healthy',
    health_status_reason: null,
    replacement_of: null,
    rebalance_recommended_at: null,
    vnic_profile_ids: null,
    created_at: at,
    updated_at: s.now(),
  };
  s.instances.set(vmId, i);
  const vmStatus: EngineVmRec['status'] = state === 'pending' ? 'image_locked' : state === 'failed' ? 'down' : 'up';
  s.vms.set(vmId, { id: vmId, name: instanceName(g.naming_template, rowId), status: vmStatus, cluster, host: vmStatus === 'up' ? host : undefined });
  return i;
}

/** Browser clock of the e2e tests (tests/e2e/helpers/fixtures.ts): the notice below has 1:35 left then. */
export const NOTICE_TERMINATION_TIME = '2026-12-20T14:01:35Z';

const LAUNCH = 'autoscaling:EC2_INSTANCE_LAUNCH';
const LAUNCH_ERROR = 'autoscaling:EC2_INSTANCE_LAUNCH_ERROR';
const TERMINATE = 'autoscaling:EC2_INSTANCE_TERMINATE';
const TERMINATE_ERROR = 'autoscaling:EC2_INSTANCE_TERMINATE_ERROR';
const WARNING = 'autoscaling:EC2_INSTANCE_TERMINATION_WARNING';
const WARNING_CANCELLED = 'autoscaling:EC2_INSTANCE_TERMINATION_WARNING_CANCELLED';

/**
 * Stage 8: notification targets, lifecycle hooks with open actions, group
 * notifications, activities, a web VM under the termination notice and a
 * protected one. Runs last and takes its ids from the second sequence, so
 * the ids and times of the rest stay as they were.
 */
function lifecycleSeed(s: Session, groups: { web: Group; batch: Group; k8s: Group; legacy: Group }) {
  const { web, batch, k8s, legacy } = groups;
  batch.termination_notice_seconds = 0;
  k8s.termination_notice_seconds = 300;

  const hooksTarget = addTarget(s, { name: 'ops-webhook', type: 'webhook', url: 'https://hooks.example.com/autoscaling', secret: 'hmac-key' });
  const queue = addTarget(s, {
    name: 'asg-events',
    type: 'sqs',
    url: 'https://sqs.eu-central-1.amazonaws.com/123456789012/asg-events',
    region: 'eu-central-1',
    access_key_id: 'AKIAEXAMPLE7Q2N4',
    secret: 'aws-secret',
  });
  const alerts = addTarget(s, { name: 'alerts-sns', type: 'sns', topic_arn: 'arn:aws:sns:eu-central-1:123456789012:asg-alerts', region: 'eu-central-1' });
  addTarget(s, { name: 'legacy-rabbit', type: 'amqp', url: 'amqp://asg@rabbit.unreachable.example:5672/ops', exchange: 'autoscaling', routing_key: 'events', secret: 'guest' });

  const hook = (g: Group, h: Partial<LifecycleHook> & Pick<LifecycleHook, 'name' | 'transition'>) => {
    const at = s.now();
    const full: LifecycleHook = {
      default_result: 'ABANDON',
      heartbeat_timeout: 3600,
      notification_target_id: null,
      notification_metadata: null,
      ...h,
      id: s.uuid2(),
      autoscaling_group_id: g.id,
      created_at: at,
      updated_at: at,
    };
    s.hooks.set(full.id, full);
    return full;
  };
  hook(web, { name: 'configure', transition: LAUNCHING, default_result: 'ABANDON', heartbeat_timeout: 600, notification_target_id: hooksTarget.id, notification_metadata: '{"playbook": "web.yml"}' });
  hook(web, { name: 'save-logs', transition: TERMINATING, default_result: 'CONTINUE', heartbeat_timeout: 300, notification_target_id: hooksTarget.id });
  const cmdb = hook(batch, { name: 'register-cmdb', transition: LAUNCHING, default_result: 'CONTINUE', heartbeat_timeout: 1800, notification_target_id: queue.id });
  const drainNode = hook(k8s, { name: 'drain-node', transition: TERMINATING, default_result: 'CONTINUE', heartbeat_timeout: 900, notification_target_id: queue.id });

  const put = (g: Group, t: NotificationTarget, events: string[]) => {
    const at = s.now();
    s.groupNotifications.set(`${g.id}/${t.id}`, { autoscaling_group_id: g.id, notification_target_id: t.id, events: [...events].sort() as GroupNotification['events'], created_at: at, updated_at: at });
  };
  put(web, hooksTarget, [LAUNCH, LAUNCH_ERROR, TERMINATE, WARNING, WARNING_CANCELLED]);
  put(web, alerts, [LAUNCH_ERROR, TERMINATE_ERROR]);
  put(k8s, queue, [WARNING, WARNING_CANCELLED]);

  const all = [...s.instances.values()];
  const name = (i: Instance) => s.vms.get(i.instance_id)?.name ?? i.instance_id;
  const of = (g: Group) => all.filter((i) => i.autoscaling_group_id === g.id);

  // the instances of the groups: their launches, the batch VM waiting for its hook, the k8s
  // node draining, a protected web VM and one under the termination notice
  for (const i of all) {
    const g = s.groups.get(i.autoscaling_group_id!)!;
    const failed = i.status === 'failed';
    addActivity(s, g, {
      activity: 'launch',
      instance_id: i.instance_id,
      description: `Launching a new VM: ${name(i)}`,
      cause: g.scaling_mode === 'manual' ? 'The desired capacity was raised' : 'A scaling policy raised the desired capacity',
      status: failed ? 'Failed' : i.provisioned ? 'Successful' : 'InProgress',
      status_message: failed ? 'The VM got no IP address within 600 s' : null,
    }, i.created_at);
  }
  const [pendingBatch] = of(batch).filter((i) => i.lifecycle_state === 'Pending');
  pendingBatch.lifecycle_state = 'Pending:Wait';
  startAction(s, cmdb, pendingBatch);
  const [draining] = of(k8s).filter((i) => i.lifecycle_state === 'Terminating');
  draining.lifecycle_state = 'Terminating:Wait';
  startAction(s, drainNode, draining);
  for (const i of [draining, ...of(legacy)]) {
    const g = s.groups.get(i.autoscaling_group_id!)!;
    addActivity(s, g, {
      activity: 'terminate',
      instance_id: i.instance_id,
      description: `Terminating VM: ${name(i)}`,
      cause: g.marked_for_deletion ? 'The group is being deleted' : 'Removal requested via the API; the group launches a replacement',
      status: 'InProgress',
    });
  }
  of(web)[2].protected_from_scale_in = true;

  // scaling in from 4 to 3: the oldest version-2 VM got the notice
  const notice = instance(s, web, 2, 'in-service', 'Production', 'host-01', () => s.uuid2());
  Object.assign(notice, { status: 'terminating', lifecycle_state: 'InService:TerminationNotice', termination_time: NOTICE_TERMINATION_TIME });
  addActivity(s, web, { activity: 'launch', instance_id: notice.instance_id, description: `Launching a new VM: ${name(notice)}`, cause: 'A scaling policy raised the desired capacity', status: 'Successful' }, notice.created_at);
  addActivity(s, web, {
    activity: 'terminate',
    instance_id: notice.instance_id,
    description: `Terminating VM: ${name(notice)}`,
    cause: 'A scaling policy lowered the desired capacity from 4 to 3; termination notice until 2026-12-20 14:01:35',
    status: 'InProgress',
  });
  addActivity(s, web, {
    activity: 'terminate',
    instance_id: of(web)[0].instance_id,
    description: `Terminating VM: ${name(of(web)[0])}`,
    cause: 'A scaling policy lowered the desired capacity from 4 to 3',
    status: 'Cancelled',
    status_message: 'The capacity was needed again before the termination notice ran out',
  });
  addActivity(s, web, {
    activity: 'detach',
    instance_id: s.uuid2(),
    description: 'Detaching VM: web-0c41d2',
    cause: 'Detached via the API; the group launches a replacement',
    status: 'Successful',
  });
}

/**
 * Stage 9: the load balancers of ovirt-provider-ovn (web-lb with two pools,
 * api-lb with two, one of them with a member of another VM) and the group
 * orders-api behind api-pool, with the lb health check and the maintenance
 * policy 100/200: one instance in service, one unhealthy with its replacement
 * launching, one in standby. Runs last, with its own ids and fixed times, so
 * that the ids and times of the rest and of what tests create stay as they were.
 */
function balancingSeed(s: Session, lt: LaunchTemplate, profileId: string) {
  const id = () => s.uuid3();
  const at = (hhmm: string, d = 20) => `2026-12-${d}T${hhmm}:00Z`;
  const p = s.provider;
  const network = (name: string) => {
    const n = { id: id(), name, port_security_enabled: true };
    p.networks.push(n);
    return n;
  };
  const subnet = (name: string, cidr: string, net: { id: string }) => {
    const x = { id: id(), name, cidr, network_id: net.id, ip_version: 4 as const };
    p.subnets.push(x);
    return x;
  };
  const balancer = (name: string, vip: string, sub: { id: string }, operating = 'ONLINE') => {
    const x = { id: id(), name, vip_address: vip, vip_subnet_id: sub.id, provisioning_status: 'ACTIVE', operating_status: operating };
    p.loadbalancers.push(x);
    return x;
  };
  const pool = (name: string, lb: { id: string }, monitor: boolean, others = 0) => {
    const x = {
      id: id(),
      name,
      protocol: 'TCP',
      lb_algorithm: 'SOURCE_IP_PORT',
      healthmonitor_id: monitor ? id() : null,
      listeners: [] as { id: string }[],
      loadbalancers: [{ id: lb.id }],
      members: Array.from({ length: others }, () => ({ id: id() })),
    };
    p.pools.push(x);
    return x;
  };
  const listener = (name: string, lb: { id: string }, port: number, to: ReturnType<typeof pool>) => {
    const x = { id: id(), name, protocol: 'TCP', protocol_port: port, default_pool_id: to.id, loadbalancers: [{ id: lb.id }] };
    p.listeners.push(x);
    to.listeners.push({ id: x.id });
  };
  const frontend = subnet('frontend-v4', '10.10.0.0/24', network('prod-frontend'));
  const backend = subnet('backend-v4', '10.20.0.0/24', network('prod-backend'));
  const webLb = balancer('web-lb', '10.10.0.10', frontend);
  const apiLb = balancer('api-lb', '10.20.0.10', backend, 'DEGRADED');
  listener('web-http', webLb, 80, pool('web-pool', webLb, true));
  listener('web-https', webLb, 443, pool('web-tls-pool', webLb, false));
  const apiPool = pool('api-pool', apiLb, true, 1);
  listener('api-http', apiLb, 8080, apiPool);
  listener('api-admin', apiLb, 9090, pool('api-admin-pool', apiLb, false));

  const g = group(
    s,
    {
      name: 'orders-api',
      launch_template_id: lt.id,
      launch_template_version: '$Default',
      cluster_configuration_profile_id: profileId,
      min_size: 1,
      max_size: 4,
      desired_capacity: 2,
      naming_template: 'orders',
      scaling_mode: 'manual',
      tags: { team: 'orders' },
      health_check_type: 'lb',
      health_check_grace_period: 300,
      instance_maintenance_policy: { min_healthy_percentage: 100, max_healthy_percentage: 200 },
    },
    { id: id(), at: at('15:00', 19) },
  );
  const a = {
    id: id(),
    autoscaling_group_id: g.id,
    pool_id: apiPool.id,
    loadbalancer_id: apiLb.id,
    protocol_port: 8080,
    subnet_id: backend.id,
    deregistration_delay: 120,
    state: 'Added' as const,
    created_at: at('15:05', 19),
    updated_at: at('15:05', 19),
  };
  s.lbAttachments.set(a.id, a);

  const vm = (created: string, fields: Partial<Instance>, vmStatus: EngineVmRec['status'], host?: string): Instance => {
    const rowId = id();
    const vmId = id();
    const i: Instance = {
      instance_id: vmId,
      status: 'up',
      provisioned: true,
      autoscaling_group_id: g.id,
      launch_template_id: lt.id,
      launch_template_version: 1,
      id: rowId,
      provisioned_at: null,
      termination_requested: null,
      lifecycle_state: 'InService',
      protected_from_scale_in: false,
      termination_time: null,
      health_status: 'Healthy',
      health_status_reason: null,
      replacement_of: null,
      created_at: created,
      updated_at: created,
      ...fields,
    };
    s.instances.set(vmId, i);
    s.vms.set(vmId, { id: vmId, name: instanceName(g.naming_template, rowId), status: vmStatus, cluster: 'Production', host });
    return i;
  };
  const healthy = vm(at('08:10'), { provisioned_at: at('08:14') }, 'up', 'host-01');
  const sick = vm(at('08:10'), { provisioned_at: at('08:15'), health_status: 'Unhealthy', health_status_reason: `The health monitor of load balancer pool ${apiPool.id} reports an error`, updated_at: at('09:30') }, 'up', 'host-02');
  const standby = vm(at('08:11'), { status: 'standby', lifecycle_state: 'Standby', provisioned_at: at('08:16'), updated_at: at('09:10') }, 'up', 'host-03');
  const replacement = vm(at('09:31'), { status: 'image_locked', provisioned: false, lifecycle_state: 'Pending', replacement_of: sick.instance_id }, 'image_locked');
  addMember(s, a, healthy, 'ONLINE', at('08:14'));
  addMember(s, a, sick, 'ERROR', at('08:15'));

  const name = (i: Instance) => s.vms.get(i.instance_id)!.name;
  const activity = (i: Instance, kind: 'launch' | 'enter_standby', started: string, status: 'Successful' | 'InProgress', cause: string, description: string) =>
    addActivity(s, g, { id: id(), activity: kind, instance_id: i.instance_id, description, cause, status }, started);
  for (const i of [healthy, sick, standby]) {
    activity(i, 'launch', i.created_at, 'Successful', 'The desired capacity was raised', `Launching a new VM: ${name(i)}`);
  }
  activity(standby, 'enter_standby', at('09:10'), 'Successful', 'Moved to standby via the API; the desired capacity was lowered by one', `Moving VM to standby: ${name(standby)}`);
  activity(
    replacement,
    'launch',
    replacement.created_at,
    'InProgress',
    `An instance was started to replace the unhealthy instance ${name(sick)} (${sick.health_status_reason})`,
    `Launching a new VM: ${name(replacement)}`,
  );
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
  if (scenario === 'admin-user') s.engineUser = 'admin@internal';

  const eng = (kind: Parameters<Session['engineId']>[0], name: string) => s.engineId(kind, name)!;
  const webLt = addLaunchTemplate(
    s,
    'web-frontend',
    'Web tier: nginx on RHEL 9',
    {
      template_id: web,
      description: 'First version',
      vnic_profiles: [{ nic: 'nic1', vnic_profile_id: eng('vnicProfiles', 'frontend') }],
      initialization: { custom_script: WEB_INIT, timezone: 'Europe/Berlin', authorized_ssh_keys: WEB_KEYS },
      tags: { tier: 'web' },
    },
    day(10),
  );
  nextVersion(s, webLt, { description: 'More memory, spread over hosts', cpu: 4, memory_gb: 8, disk_size_gb: 30, placement: { affinity: 'migratable', affinity_group_ids: [eng('affinityGroups', 'web-spread')] } }, day(14));
  nextVersion(s, webLt, { description: 'whoami page', initialization: { custom_script: WEB_INIT_V3, timezone: 'Europe/Berlin', authorized_ssh_keys: WEB_KEYS }, cpu_profile_id: eng('cpuProfiles', 'prod-limited') }, day(18, 16));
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
    max_instance_lifetime: 30 * 86400,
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
    // a Kubernetes service sets the capacity and drains its nodes in the hook drain-node
    scaling_mode: 'manual',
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
  lifecycleSeed(s, { web: webGroup, batch, k8s, legacy });
  balancingSeed(s, legacyLt, large);
  refreshSeed(s, webGroup, batch);
  networksSeed(s, webGroup);
  if (scenario === 'affinity') affinitySeed(s, k8sLt, small);
  if (scenario === 'managed') managedSeed(s, { node: k8s2, lb: web }, large);
  if (scenario === 'balancers') balancersSeed(s, legacyLt, large);
}

/** 2.4: groups with a load balancer the service made for them. Only in the scenario balancers. */
function balancersSeed(s: Session, lt: LaunchTemplate, profileId: string) {
  const id = () => s.uuid7();
  const p = s.provider;
  p.providers.push({ name: 'envoy', description: 'Application load balancers' });
  const certificate = (name: string, hostnames: string[], not_after: string, operator: { name: string } | null = null) => {
    const x = { id: id(), name, hostnames, not_after, operator };
    p.certificates.push(x);
    return x.id;
  };
  const tls = certificate('shop-tls', ['shop.example.com', 'www.shop.example.com'], '2027-06-01T00:00:00Z');
  certificate('wildcard', ['*.example.com'], '2027-11-15T00:00:00Z');
  certificate('prod-ingress', ['k8s.example.com'], '2027-03-01T00:00:00Z', { name: 'Kubernetes' });
  const subnet = (name: string) => p.subnets.find((x) => x.name === name)!.id;
  const add = (name: string, load_balancer: Group['load_balancer'], health_check_type: Group['health_check_type']) => {
    const g = group(
      s,
      {
        name,
        launch_template_id: lt.id,
        launch_template_version: '$Default',
        cluster_configuration_profile_id: profileId,
        min_size: 1,
        max_size: 4,
        desired_capacity: 2,
        naming_template: name,
        scaling_mode: 'manual',
        health_check_type,
        load_balancer,
      },
      { id: id(), at: '2026-12-20T09:10:00Z' },
    );
    for (const host of ['host-01', 'host-02']) instance(s, g, 1, 'in-service', 'Production', host, id);
    reconcileBalancer(s, g);
    return s.groupBalancers.find((x) => x.group === g.id)!;
  };
  const shop = add(
    'shop',
    {
      type: 'application',
      subnet_id: subnet('frontend-v4'),
      member_subnet_id: subnet('backend-v4'),
      listeners: [
        { protocol: 'HTTP', port: 80, target_port: 8080, certificate_id: null },
        { protocol: 'HTTPS', port: 443, target_port: 8080, certificate_id: tls },
      ],
      algorithm: 'LEAST_CONNECTIONS',
      health_check: { type: 'HTTP', path: '/healthz', expected_codes: '200', interval: 10, timeout: 5, healthy_threshold: 3, unhealthy_threshold: 3 },
      deregistration_delay: 120,
    },
    'lb',
  );
  Object.assign(shop, { state: 'Active', state_reason: null });
  Object.assign(p.loadbalancers.find((x) => x.id === shop.loadbalancer_id)!, { provisioning_status: 'ACTIVE', operating_status: 'ONLINE' });
  const dns = add(
    'dns',
    {
      type: 'network',
      subnet_id: subnet('backend-v4'),
      member_subnet_id: null,
      listeners: [
        { protocol: 'UDP', port: 53, target_port: 53, certificate_id: null },
        { protocol: 'TCP', port: 53, target_port: 53, certificate_id: null },
      ],
      algorithm: null,
      health_check: null,
      deregistration_delay: 0,
    },
    'ovirt',
  );
  Object.assign(dns, { state: 'Error', state_reason: 'PUT https://ovirt-engine.test/ovirt-loadbalancing-api/v2/lbaas/listeners: HTTP 409 Port 53 is taken' });
}

/** 2.4: groups, launch templates and a notification target with an operator. Only in the scenario managed. */
function managedSeed(s: Session, templates: { node: string; lb: string }, profileId: string) {
  const id = () => s.uuid6();
  const kubernetes: Operator = {
    name: 'Kubernetes',
    url: '/ovirt-k8s-service-ui/#/clusters/prod',
    webadmin_place: 'kubernetes',
    user_id: id(),
    user_name: 'ovirt-k8s-service@internal-authz',
  };
  // a UI on another host: it opens in a new tab
  const balancing: Operator = {
    name: 'Load Balancing',
    url: 'https://balancing.example.com/#/load-balancers/shop',
    webadmin_place: null,
    user_id: id(),
    user_name: 'ovirt-loadbalancing@internal-authz',
  };
  const launch = (name: string, description: string, template_id: string, operator: Operator) =>
    Object.assign(addLaunchTemplate(s, name, description, { template_id }, '2026-12-20T09:00:00Z'), { operator });
  const nodeLt = launch('ovks-prod', 'Nodes of the cluster prod', templates.node, kubernetes);
  const lbLt = launch('alb-shop', 'VMs of the load balancer shop', templates.lb, balancing);
  const target = addTarget(s, { name: 'ovks-prod', type: 'webhook', url: 'https://ovirt-engine.test/ovirt-k8s-service/hooks/prod', secret: 'hmac-key', operator: kubernetes });
  const add = (name: string, desired: number, lt: LaunchTemplate, operator: Operator) =>
    group(
      s,
      {
        name,
        launch_template_id: lt.id,
        launch_template_version: '$Default',
        cluster_configuration_profile_id: profileId,
        min_size: 1,
        max_size: 5,
        desired_capacity: desired,
        naming_template: name,
        scaling_mode: 'manual',
        operator,
      },
      { id: id(), at: '2026-12-20T09:05:00Z' },
    );
  const masters = add('ovks-prod-masters', 3, nodeLt, kubernetes);
  const nodes = add('ovks-prod-nodes', 3, nodeLt, kubernetes);
  const alb = add('alb-shop', 2, lbLt, balancing);
  const hosts = ['host-01', 'host-02', 'host-03'];
  const launched = [masters, masters, masters, nodes, nodes, alb, alb].map((g, i) => instance(s, g, 1, 'in-service', g === alb ? 'Production' : 'Staging', hosts[i % 3], id));
  const failed = instance(s, nodes, 1, 'failed', 'Staging', undefined, id);
  for (const i of [...launched, failed]) {
    addActivity(s, s.groups.get(i.autoscaling_group_id!)!, {
      activity: 'launch',
      instance_id: i.instance_id,
      description: `Launching a new VM: ${s.vms.get(i.instance_id)!.name}`,
      cause: 'The desired capacity was raised',
      status: i === failed ? 'Failed' : 'Successful',
      status_message: i === failed ? 'The VM got no IP address within 600 s' : null,
    }, i.created_at);
  }
  const at = s.now();
  const hook: LifecycleHook = {
    name: 'drain-node',
    transition: TERMINATING,
    default_result: 'CONTINUE',
    heartbeat_timeout: 900,
    notification_target_id: target.id,
    notification_metadata: null,
    id: id(),
    autoscaling_group_id: nodes.id,
    created_at: at,
    updated_at: at,
  };
  s.hooks.set(hook.id, hook);
  s.groupNotifications.set(`${nodes.id}/${target.id}`, {
    autoscaling_group_id: nodes.id,
    notification_target_id: target.id,
    events: [LAUNCH, TERMINATE],
    created_at: at,
    updated_at: at,
  });
}

/** How the engine refuses to start a VM for which a hard affinity rule leaves no host. */
const NO_HOST =
  "Cannot run VM. There is no host that satisfies current scheduling constraints. See below for details:, The host host-04 did not satisfy internal filter VmAffinityGroups because it matched negative affinity rules 1 'asg-k8s-masters'.";

/**
 * 2.3: k8s-masters keeps its VMs on different hosts with a hard rule, and Staging has one
 * host: the first VM runs there, the second waits for a host (the third is not created
 * meanwhile). Only in the scenario affinity.
 */
function affinitySeed(s: Session, lt: LaunchTemplate, profileId: string) {
  const id = () => s.uuid6();
  const g = group(
    s,
    {
      name: 'k8s-masters',
      launch_template_id: lt.id,
      launch_template_version: '$Latest',
      cluster_configuration_profile_id: profileId,
      min_size: 1,
      max_size: 3,
      desired_capacity: 3,
      naming_template: 'k8s-mst',
      scaling_mode: 'manual',
      tags: { 'kubernetes.io/cluster': 'staging' },
      affinity: { rule: 'spread', enforcing: true, affinity_group_ids: [] },
    },
    { id: id(), at: '2026-12-20T09:20:00Z' },
  );
  const running = instance(s, g, 1, 'in-service', 'Staging', 'host-04', id);
  const waiting = instance(s, g, 1, 'pending', 'Staging', undefined, id);
  // created, its disks are ready, and it did not start
  Object.assign(waiting, { status: 'down', placement_reason: NO_HOST });
  s.vms.get(waiting.instance_id)!.status = 'down';
  for (const i of [running, waiting]) {
    addActivity(s, g, {
      activity: 'launch',
      instance_id: i.instance_id,
      description: `Launching a new VM: ${s.vms.get(i.instance_id)!.name}`,
      cause: 'The desired capacity was raised',
      status: i === running ? 'Successful' : 'InProgress',
    }, i.created_at);
  }
  reconcileAffinity(s, g);
}

/**
 * 2.1: the security groups of ovirt-provider-ovn and the networks of web-frontend: nic1 on
 * prod-frontend with web-http and ssh-admin; it was on prod-backend before, and its VM of
 * version 1 still is. Runs last, with its own ids.
 */
function networksSeed(s: Session, web: Group) {
  const p = s.provider;
  // the networks are in the data center Default; Edge has an ovirtmgmt of its own (on no cluster here)
  for (const name of ['Default', 'Edge']) s.dataCenters.push({ id: s.uuid5(), name });
  for (const n of s.engine.networks.values()) n.dataCenter = 'Default';
  const edge = s.uuid5();
  s.engine.networks.set(edge, { id: edge, name: 'ovirtmgmt', dataCenter: 'Edge', clusters: [] });
  // staging-net at the provider, without port security
  p.networks.push({ id: s.uuid5(), name: 'staging-net', port_security_enabled: false });
  const sg = (name: string, description: string) => {
    const x = { id: s.uuid5(), name, description };
    p.security_groups.push(x);
    return x.id;
  };
  sg('Default', 'Default security group');
  const http = sg('web-http', 'HTTP and HTTPS from anywhere');
  const ssh = sg('ssh-admin', 'SSH from the admin network');
  sg('db-clients', 'PostgreSQL from the application tier');
  const eng = (name: string) => s.engineId('networks', name)!;
  web.network_interfaces = [{ nic: 'nic1', network_id: eng('prod-backend'), security_group_ids: [http] }];
  reconcileNetworks(s, web);
  const former = s.groupProfiles.find((x) => x.group === web.id)!;
  web.network_interfaces = [{ nic: 'nic1', network_id: eng('prod-frontend'), security_group_ids: [http, ssh] }];
  const vms = [...s.instances.values()].filter((i) => i.autoscaling_group_id === web.id);
  // the VM of version 1 was launched on prod-backend, the others after the change
  for (const i of vms) if (i.launch_template_version === 1) i.vnic_profile_ids = { nic1: former.vnic_profile_id };
  reconcileNetworks(s, web);
  const current = s.groupProfiles.find((x) => x.group === web.id && x.current)!;
  for (const i of vms) if (i.launch_template_version !== 1) i.vnic_profile_ids = { nic1: current.vnic_profile_id };
}

/**
 * Stage 10: instance refreshes. web-frontend has one in progress (no desired
 * configuration, skip matching: its VM of version 1 is to be replaced) and a
 * successful one; batch-workers a rolled back and a cancelled one (no active
 * refresh: tests edit its launch template). Runs last, with its own ids and
 * fixed times.
 */
function refreshSeed(s: Session, web: Group, batch: Group) {
  const at = (d: number, hhmm: string) => `2026-12-${d}T${hhmm}:00Z`;
  const add = (g: Group, r: Partial<InstanceRefresh> & Pick<InstanceRefresh, 'status' | 'created_at'>, prefs: Partial<InstanceRefresh['preferences']> = {}) => {
    const row: InstanceRefresh = {
      id: s.uuid4(),
      autoscaling_group_id: g.id,
      status_reason: null,
      start_time: null,
      end_time: null,
      percentage_complete: 0,
      instances_to_update: 0,
      checkpoint_until: null,
      desired_configuration: null,
      rollback_configuration: null,
      updated_at: r.end_time ?? r.start_time ?? r.created_at,
      ...r,
      preferences: {
        min_healthy_percentage: 90,
        max_healthy_percentage: 100,
        instance_warmup: g.health_check_grace_period ?? 300,
        skip_matching: false,
        checkpoint_percentages: null,
        checkpoint_delay: 3600,
        auto_rollback: false,
        scale_in_protected_instances: 'Ignore',
        ...prefs,
      },
    };
    s.instanceRefreshes.set(row.id, row);
    return row;
  };
  const config = (g: Group, version: string) => ({ launch_template_id: g.launch_template_id, launch_template_version: version });

  add(
    web,
    {
      status: 'Successful',
      created_at: at(14, '10:05'),
      start_time: at(14, '10:06'),
      end_time: at(14, '10:48'),
      percentage_complete: 100,
      desired_configuration: config(web, '$Default'),
      rollback_configuration: config(web, '1'),
    },
    { checkpoint_percentages: [50, 100], checkpoint_delay: 600 },
  );
  const started = at(20, '13:41');
  const old = [...s.instances.values()].filter((i) => i.autoscaling_group_id === web.id && i.launch_template_version === 1);
  for (const i of old) i.rebalance_recommended_at = started;
  const active = add(
    web,
    { status: 'InProgress', created_at: at(20, '13:40'), start_time: started, instances_to_update: old.length },
    { min_healthy_percentage: 100, max_healthy_percentage: 150, skip_matching: true },
  );
  s.refreshInstances.set(active.id, old.map((i) => i.instance_id));

  add(
    batch,
    {
      status: 'Cancelled',
      status_reason: 'Cancelled via the API: waiting for the replacements in progress',
      created_at: at(12, '09:30'),
      start_time: at(12, '09:31'),
      end_time: at(12, '09:47'),
      percentage_complete: 50,
      instances_to_update: 2,
    },
  );
  add(
    batch,
    {
      status: 'RollbackSuccessful',
      created_at: at(17, '15:10'),
      start_time: at(17, '15:11'),
      end_time: at(17, '15:52'),
      percentage_complete: 100,
      desired_configuration: config(batch, '2'),
      rollback_configuration: config(batch, '1'),
    },
    { auto_rollback: true, instance_warmup: 120 },
  );
}
