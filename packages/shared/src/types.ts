// Resource types generated from the OpenAPI contract (contracts/autoscaling-v2.yaml).
// Do not define resource shapes by hand: run `make gen` after the contract changes.
//
// Responses are Readable<> and request bodies Writable<>, as openapi-fetch
// returns and takes them, so that hook results and these aliases agree.
import type { Readable, Writable } from 'openapi-typescript-helpers';
import type { components, paths as AsgPaths } from './gen/autoscaling';

export type { AsgPaths };

type S = components['schemas'];
type R = { [K in keyof S]: Readable<S[K]> };
type W = { [K in keyof S]: Writable<S[K]> };

export type Group = R['Group'];
export type GroupCreate = W['GroupCreate'];
export type GroupUpdate = W['GroupUpdate'];
/** The service that manages a group, launch template or notification target, and its engine user */
export type Operator = R['Operator'];
export type NetworkInterface = W['NetworkInterface'];
export type GroupVnicProfile = R['GroupVnicProfile'];
export type GroupAffinity = W['GroupAffinity'];
export type GroupAffinityGroup = R['GroupAffinityGroup'];
export type DesiredCapacity = W['DesiredCapacity'];
export type SuspendedProcess = R['SuspendedProcess'];
export type ProcessName = SuspendedProcess['process'];
export type Policy = R['Policy'];
export type PolicyCreate = W['PolicyCreate'];
export type PolicyUpdate = W['PolicyUpdate'];
export type ClusterProfile = R['ClusterProfile'];
export type ClusterProfileCreate = W['ClusterProfileCreate'];
export type ClusterProfileUpdate = W['ClusterProfileUpdate'];
export type Instance = R['Instance'];
export type LaunchTemplate = R['LaunchTemplate'];
export type LaunchTemplateCreate = W['LaunchTemplateCreate'];
export type LaunchTemplateUpdate = W['LaunchTemplateUpdate'];
export type LaunchTemplateVersion = R['LaunchTemplateVersion'];
export type LaunchTemplateVersionCreate = W['LaunchTemplateVersionCreate'];
export type LaunchTemplateData = W['LaunchTemplateData'];
export type Initialization = W['Initialization'];
export type NicConfiguration = W['NicConfiguration'];
export type Placement = W['Placement'];
export type VnicProfileAssignment = W['VnicProfileAssignment'];
export type CustomProperty = W['CustomProperty'];
export type InitKind = NonNullable<LaunchTemplateVersion['init_kind']>;
export type LifecycleHook = R['LifecycleHook'];
export type LifecycleHookCreate = W['LifecycleHookCreate'];
export type LifecycleHookUpdate = W['LifecycleHookUpdate'];
export type LifecycleAction = R['LifecycleAction'];
export type NotificationTarget = R['NotificationTarget'];
export type NotificationTargetCreate = W['NotificationTargetCreate'];
export type NotificationTargetUpdate = W['NotificationTargetUpdate'];
export type NotificationTestResult = R['NotificationTestResult'];
export type GroupNotification = R['GroupNotification'];
export type Activity = R['Activity'];
export type InstanceMetadata = R['InstanceMetadata'];
export type InstanceHealth = W['InstanceHealth'];
export type EnterStandby = W['EnterStandby'];
export type InstanceMaintenancePolicy = W['InstanceMaintenancePolicy'];
export type LoadBalancerAttachment = R['LoadBalancerAttachment'];
export type LoadBalancerAttachmentCreate = W['LoadBalancerAttachmentCreate'];
export type LoadBalancerAttachmentUpdate = W['LoadBalancerAttachmentUpdate'];
export type LoadBalancerMember = R['LoadBalancerMember'];
/** The load balancer the service makes for a group: what it is like (load_balancer) ... */
export type GroupLoadBalancer = W['GroupLoadBalancer'];
export type LoadBalancerListener = W['LoadBalancerListener'];
/** ... and the one it made */
export type GroupBalancer = R['GroupBalancer'];
export type InstanceRefresh = R['InstanceRefresh'];
export type InstanceRefreshCreate = W['InstanceRefreshCreate'];
export type RefreshPreferences = W['RefreshPreferences'];
export type DesiredConfiguration = W['DesiredConfiguration'];
export type RefreshStatus = InstanceRefresh['status'];
export type ProtectedInstances = InstanceRefresh['preferences']['scale_in_protected_instances'];
export type HealthCheckType = NonNullable<Group['health_check_type']>;
export type HealthStatus = NonNullable<Instance['health_status']>;
export type Transition = LifecycleHook['transition'];
export type LifecycleResult = NonNullable<LifecycleHook['default_result']>;
export type TargetType = NotificationTarget['type'];
export type NotificationEvent = GroupNotification['events'][number];
/** Lifecycle state of the service (AWS names) */
export type ApiLifecycleState = NonNullable<Instance['lifecycle_state']>;
export type Info = R['Info'];
export type Token = R['Token'];
export type TokenRequest = W['TokenRequest'];
export type ErrorBody = R['Error'];

export type ScalingMode = NonNullable<Group['scaling_mode']>;
export type MetricName = Policy['metric_name'];
export type ComparisonOperator = Policy['comparison_operator'];

/** A VM as the BFF reports it from the engine REST API (GET /api/engine/vms). */
export interface EngineVm {
  id: string;
  name: string;
  status: string;
  cluster?: string;
  host?: string;
}

/** A template as the BFF reports it from the engine REST API (GET /api/engine/templates). */
export interface EngineTemplate {
  id: string;
  name: string;
  /** "base" for the base version, else the version name or number */
  version?: string;
  cluster?: string;
  cpus?: number;
  memoryMiB?: number;
  /** OS type, e.g. rhel_9x64: it decides between cloud-init, ignition and sysprep */
  os?: string;
}

/** An engine object as the catalog of the BFF lists it: id, name and what the dialogs show. */
export interface EngineItem {
  id: string;
  name: string;
  /** name of the cluster of a host, CPU profile or affinity group */
  cluster?: string;
  /** id of that cluster (to offer only what fits the chosen cluster) */
  clusterId?: string;
  /** network of a vNIC profile */
  network?: string;
  /** a network on an external provider (ovirt-provider-ovn): security groups apply on it */
  external?: boolean;
  /** data center of a network or a vNIC profile (names repeat across data centers) */
  dataCenter?: string;
  /** size of an instance type */
  cpus?: number;
  memoryMiB?: number;
  /** rule between the VMs of an affinity group: on different hosts, or on one (none: only a rule for hosts) */
  rule?: 'spread' | 'together';
  /** the rule is hard: a VM does not start on a host that breaks it */
  enforcing?: boolean;
  /** an affinity group the service keeps for an autoscaling group: no other VMs may be in it */
  managed?: boolean;
}

/**
 * GET /api/engine/catalog: what a launch template version may name. Lists the
 * engine could not give are empty and named in `unavailable`.
 */
export interface EngineCatalog {
  clusters: EngineItem[];
  hosts: EngineItem[];
  instanceTypes: EngineItem[];
  /** the networks a group may put the NICs of its VMs on */
  networks: EngineItem[];
  vnicProfiles: EngineItem[];
  cpuProfiles: EngineItem[];
  affinityGroups: EngineItem[];
  affinityLabels: EngineItem[];
  unavailable: string[];
}

/** A load balancer of ovirt-provider-ovn (Octavia API) as the provider catalog of the BFF lists it. */
export interface ProviderLoadBalancer {
  id: string;
  name: string;
  vipAddress?: string;
  vipSubnetId?: string;
  provisioningStatus?: string;
  operatingStatus?: string;
  /** ovn: also in the UI of ovirt-provider-ovn; envoy: only at ovirt-loadbalancing-provider */
  provider?: string;
  /** name of the service that manages it: only that one attaches groups to its pools */
  operator?: string;
}

export interface ProviderListener {
  id: string;
  name: string;
  loadBalancerId?: string;
  protocol?: string;
  port?: number;
  defaultPoolId?: string;
}

export interface ProviderPool {
  id: string;
  name: string;
  loadBalancerId?: string;
  listenerIds: string[];
  protocol?: string;
  algorithm?: string;
  healthMonitorId?: string;
  /** members of the pool, the ones of the autoscaling groups and the others */
  members: number;
}

export interface ProviderSubnet {
  id: string;
  name: string;
  cidr?: string;
  networkId?: string;
  /** name of the network: the NICs of the VMs need a vNIC profile on it */
  network?: string;
}

/** A security group of ovirt-provider-ovn, for the network interfaces of groups. */
export interface ProviderSecurityGroup {
  id: string;
  name: string;
  description?: string;
}

/** A certificate of ovirt-loadbalancing-provider, for the HTTPS listeners of groups. */
export interface ProviderCertificate {
  id: string;
  name: string;
  hostnames: string[];
  notAfter?: string;
  /** name of the service that manages it: only that one may use it */
  operator?: string;
}

/**
 * GET /api/provider/catalog: load balancers, listeners, pools and subnets of
 * ovirt-provider-ovn, for the attach dialog and the names of attachments.
 * Subnets the provider could not give are empty and named in `unavailable`.
 */
export interface ProviderCatalog {
  loadBalancers: ProviderLoadBalancer[];
  listeners: ProviderListener[];
  pools: ProviderPool[];
  subnets: ProviderSubnet[];
  /** optional, like subnets: named in `unavailable` when the provider does not give them */
  securityGroups: ProviderSecurityGroup[];
  /** application load balancers can be made: ovirt-loadbalancing-provider only */
  applicationLoadBalancers: boolean;
  /** false while that service has no certificates, and so no HTTPS either */
  httpsListeners: boolean;
  /** empty when application load balancers cannot be made; optional, like subnets */
  certificates: ProviderCertificate[];
  unavailable: string[];
}

/** GET /api/capabilities of the BFF. */
export interface Capabilities {
  version: string;
  /** commit (with -dirty for uncommitted changes) and UTC date of the image build */
  build: { commit: string; date: string };
  /** the engine API is configured (VM and template names) */
  engine: boolean;
  /** the Keystone of ovirt-provider-ovn is configured (names of load balancers and pools) */
  provider: boolean;
}
