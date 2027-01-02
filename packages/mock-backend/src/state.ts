// In-memory state of one mock session (one token = one isolated backend + engine).
import type {
  Activity,
  ClusterProfile,
  Group,
  GroupBalancer,
  GroupNotification,
  Instance,
  InstanceRefresh,
  LaunchTemplate,
  LaunchTemplateVersion,
  LifecycleAction,
  LifecycleHook,
  LoadBalancerAttachment,
  LoadBalancerMember,
  NotificationTarget,
  Policy,
} from '@asg-ui/shared';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** tells the reason to a program, next to detail ("managed") */
    readonly code?: string,
  ) {
    super(message);
  }
}

export interface EngineVmRec {
  id: string;
  name: string;
  status: 'up' | 'down' | 'powering_up' | 'image_locked' | 'paused';
  cluster: string;
  host?: string;
}

export interface EngineTemplateRec {
  id: string;
  name: string;
  /** null: the base version */
  versionName: string | null;
  versionNumber: number;
  cluster: string;
  cpus: number;
  memoryMiB: number;
  /** OS type: windows_* -> sysprep, *rhcos* / *coreos* / *fcos* -> ignition, else cloud-init */
  os: string;
  /** size of the boot disk: a version may only grow it */
  diskGb: number;
  /** initialization of the template (new VMs inherit it) */
  init?: { custom_script?: string } | null;
}

/** An engine object of the catalog: cluster, host, instance type, vNIC profile, ... */
export interface EngineObjectRec {
  id: string;
  name: string;
  /** cluster name (hosts, CPU profiles, affinity groups) */
  cluster?: string;
  /** network name (vNIC profiles) */
  network?: string;
  /** a network of an external provider (networks): security groups apply on it */
  external?: boolean;
  /** the clusters a network is attached to (networks; none: all) */
  clusters?: string[];
  /** data center name (networks) */
  dataCenter?: string;
  cpus?: number;
  memoryMiB?: number;
  /** rule between the VMs of an affinity group: on different hosts, or on one */
  rule?: 'spread' | 'together';
  /** the rule is hard (affinity groups) */
  enforcing?: boolean;
}

export type EngineKind = 'clusters' | 'hosts' | 'instanceTypes' | 'networks' | 'vnicProfiles' | 'cpuProfiles' | 'affinityGroups' | 'affinityLabels';

/** Objects of ovirt-provider-ovn as its Octavia and networking APIs give them (the fields the BFF reads). */
export interface ProviderRecs {
  loadbalancers: { id: string; name: string; vip_address: string; vip_subnet_id: string; provisioning_status: string; operating_status: string; provider?: string; operator?: { name: string } | null }[];
  listeners: { id: string; name: string; protocol: string; protocol_port: number; default_pool_id: string | null; loadbalancers: { id: string }[] }[];
  pools: {
    id: string;
    name: string;
    protocol: string;
    lb_algorithm: string;
    healthmonitor_id: string | null;
    listeners: { id: string }[];
    loadbalancers: { id: string }[];
    members: { id: string }[];
  }[];
  subnets: { id: string; name: string; cidr: string; network_id: string; ip_version: 4 }[];
  networks: { id: string; name: string; port_security_enabled?: boolean }[];
  security_groups: { id: string; name: string; description: string }[];
  /** ovirt-loadbalancing-provider has ovn and envoy, ovirt-provider-ovn only ovn */
  providers: { name: string; description: string }[];
  /** /v1/certificates of ovirt-loadbalancing-provider */
  certificates: { id: string; name: string; hostnames: string[]; not_after: string; operator: { name: string } | null }[];
}

/** A load balancer the service made for a group (group_lb_crud). */
export type GroupBalancerRec = GroupBalancer & { group: string };

/** A vNIC profile the service keeps for a NIC of a group (network_crud), with the engine profile it made. */
export interface GroupProfileRec {
  id: string;
  group: string;
  nic: string;
  network_id: string;
  vnic_profile_id: string;
  name: string;
  security_group_ids: string[] | null;
  ports_security_group_ids: string[] | null;
  current: boolean;
}

/** An affinity group the service made for a group (affinity_crud). */
export interface GroupAffinityGroupRec {
  id: string;
  group: string;
  cluster_id: string;
  affinity_group_id: string;
  name: string;
  current: boolean;
}

/** An attachment as the service stores it: the member counts are added to the answers. */
export type AttachmentRec = Omit<LoadBalancerAttachment, 'members' | 'warnings'>;

export interface Fault {
  /** "asg:<operationId>", e.g. "asg:list_groups", or "engine:listVms" */
  op: string;
  status: number;
  message: string;
  times: number;
}

/** Deterministic PRNG (mulberry32) so ids are stable between runs. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function uuidFrom(rnd: () => number): string {
  const hex = Array.from({ length: 32 }, () => Math.floor(rnd() * 16).toString(16));
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export class Session {
  readonly token: string;
  readonly scenario: string;
  groups = new Map<string, Group>();
  policies = new Map<string, Policy>();
  profiles = new Map<string, ClusterProfile>();
  /** keyed by instance_id (the oVirt VM id) */
  instances = new Map<string, Instance>();
  vms = new Map<string, EngineVmRec>();
  templates = new Map<string, EngineTemplateRec>();
  /** engine objects by kind, each keyed by id */
  engine: Record<EngineKind, Map<string, EngineObjectRec>> = {
    clusters: new Map(),
    hosts: new Map(),
    instanceTypes: new Map(),
    networks: new Map(),
    vnicProfiles: new Map(),
    cpuProfiles: new Map(),
    affinityGroups: new Map(),
    affinityLabels: new Map(),
  };
  launchTemplates = new Map<string, LaunchTemplate>();
  /** versions of a launch template, keyed by version_number */
  launchVersions = new Map<string, Map<number, LaunchTemplateVersion>>();
  /** groups in their scaling cooldown: set-desired-capacity with honor_cooldown answers 409 */
  cooldown = new Set<string>();
  hooks = new Map<string, LifecycleHook>();
  /** lifecycle actions with their tokens (the API never returns them) */
  actions: (LifecycleAction & { token: string })[] = [];
  targets = new Map<string, NotificationTarget>();
  /** secrets of the targets, by target id: write-only in the API */
  secrets = new Map<string, string>();
  /** keyed by "<group id>/<target id>" */
  groupNotifications = new Map<string, GroupNotification>();
  activities: Activity[] = [];
  /** messages the service "sent": [target name, event] */
  sent: [string, string][] = [];
  /** load balancers of ovirt-provider-ovn (read by the BFF at /provider/...) */
  provider: ProviderRecs = { loadbalancers: [], listeners: [], pools: [], subnets: [], networks: [], security_groups: [], providers: [{ name: 'ovn', description: 'OVN' }], certificates: [] };
  /** load balancers the service made for the groups */
  groupBalancers: GroupBalancerRec[] = [];
  /** vNIC profiles of the groups, in the order they were made */
  groupProfiles: GroupProfileRec[] = [];
  /** affinity groups the service made for the groups */
  groupAffinityGroups: GroupAffinityGroupRec[] = [];
  /** data centers of the engine (the networks name theirs) */
  dataCenters: { id: string; name: string }[] = [];
  /** [LOAD_BALANCING] of the service is configured: otherwise attaching a pool answers 502 */
  providerConfigured = true;
  lbAttachments = new Map<string, AttachmentRec>();
  lbMembers: LoadBalancerMember[] = [];
  instanceRefreshes = new Map<string, InstanceRefresh>();
  /** the VMs a refresh replaces (instance_ids of the service: not in the API) */
  refreshInstances = new Map<string, string[]>();
  metricsSource: 'prometheus' | 'dwh' = 'prometheus';
  /** [OVIRT] username of the service */
  engineUser = 'ovirt-autoscaling@internal';
  controller = { healthy: true, leader: true };
  faults: Fault[] = [];
  private rnd: () => number;
  /** ids of what came with 2.0 (engine catalog, launch templates): their own sequence keeps the ids of the rest as they were */
  private rnd2: () => number;
  /** ids of load balancing (stage 9), for the same reason */
  private rnd3: () => number;
  /** ids of instance refreshes (stage 10), for the same reason */
  private rnd4: () => number;
  /** ids of group networks (2.1), for the same reason */
  private rnd5: () => number;
  /** ids of the affinity of groups (2.3), for the same reason */
  private rnd6: () => number;
  /** ids of the load balancers of groups (2.4), for the same reason */
  private rnd7: () => number;
  private clock: number;

  constructor(token: string, scenario: string, seed = 20261225) {
    this.token = token;
    this.scenario = scenario;
    this.rnd = prng(seed);
    this.rnd2 = prng(seed + 7);
    this.rnd3 = prng(seed + 9);
    this.rnd4 = prng(seed + 11);
    this.rnd5 = prng(seed + 13);
    this.rnd6 = prng(seed + 15);
    this.rnd7 = prng(seed + 17);
    this.clock = Date.parse('2026-12-20T09:00:00Z');
  }

  uuid7(): string {
    return uuidFrom(this.rnd7);
  }

  uuid6(): string {
    return uuidFrom(this.rnd6);
  }

  uuid5(): string {
    return uuidFrom(this.rnd5);
  }

  uuid3(): string {
    return uuidFrom(this.rnd3);
  }

  uuid4(): string {
    return uuidFrom(this.rnd4);
  }

  /** Id of an engine object by kind and name (undefined when the engine has none). */
  engineId(kind: EngineKind, name: string | undefined): string | undefined {
    if (!name) return undefined;
    for (const o of this.engine[kind].values()) if (o.name === name) return o.id;
    return undefined;
  }

  addEngine(kind: EngineKind, o: Omit<EngineObjectRec, 'id'>): string {
    const id = this.uuid2();
    this.engine[kind].set(id, { id, ...o });
    return id;
  }

  uuid2(): string {
    return uuidFrom(this.rnd2);
  }

  /** Minutes a cpu / ram policy has to cover at least (DWH samples about once a minute). */
  get minEvaluationPeriod(): number {
    return this.metricsSource === 'dwh' ? 2 : 1;
  }

  uuid(): string {
    return uuidFrom(this.rnd);
  }

  /** Advances the fake clock by `minutes` and returns an ISO timestamp with a Z suffix. */
  now(minutes = 1): string {
    this.clock += minutes * 60_000;
    return new Date(this.clock).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  takeFault(op: string): Fault | undefined {
    const i = this.faults.findIndex((f) => f.op === op || f.op === '*');
    if (i < 0) return undefined;
    const f = this.faults[i];
    if (--f.times <= 0) this.faults.splice(i, 1);
    return f;
  }
}

export function notFound(what: string): HttpError {
  return new HttpError(404, `${what} not found`);
}
