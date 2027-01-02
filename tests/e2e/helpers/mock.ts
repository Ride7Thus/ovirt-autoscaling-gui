// Control of the mock backend from the tests.
export const MOCK_URL = 'http://127.0.0.1:9000';

export type Scenario = 'default' | 'empty' | 'dwh' | 'standby' | 'admin-user' | 'affinity' | 'managed' | 'balancers';

export async function newSession(scenario: Scenario = 'default'): Promise<string> {
  const r = await fetch(`${MOCK_URL}/__mock/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scenario }),
  });
  if (!r.ok) throw new Error(`mock session: ${r.status}`);
  return (await r.json()).token;
}

/**
 * Makes the next `times` calls of an operation fail: "asg:list_groups" (an
 * operationId of the contract; use a status the contract documents, e.g.
 * 502) or "engine:listVms" / "engine:listTemplates" / "engine:listClusters" /
 * "engine:listInstanceTypes" ... (the fake engine) or "provider:listPools" /
 * "provider:listSubnets" ... (the fake ovirt-provider-ovn, see mock-backend/src/server.ts).
 */
export async function injectFault(token: string, op: string, status = 502, message = 'Injected failure', times = 1) {
  const r = await fetch(`${MOCK_URL}/__mock/sessions/${token}/faults`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op, status, message, times }),
  });
  if (!r.ok) throw new Error(`mock fault: ${r.status}`);
}

export interface MockState {
  groups: {
    id: string;
    name: string;
    desired_capacity: number;
    min_size: number;
    max_size: number;
    marked_for_deletion: boolean;
    suspended_processes: { process: string; reason: string | null; suspended_at: string }[];
    scaling_mode: string;
    tags: Record<string, string>;
    launch_template_id: string;
    launch_template_version: string;
    termination_notice_seconds: number;
    new_instances_protected_from_scale_in: boolean;
    health_check_type: string;
    health_check_grace_period: number;
    instance_maintenance_policy: { min_healthy_percentage: number; max_healthy_percentage: number } | null;
    max_instance_lifetime: number | null;
    network_interfaces: { nic: string; network_id: string; security_group_ids: string[] | null }[];
    affinity: { rule: string | null; enforcing: boolean; affinity_group_ids: string[] } | null;
    load_balancer: (Record<string, unknown> & { listeners: { protocol: string; port: number; target_port: number; certificate_id: string | null }[] }) | null;
  }[];
  /** load balancers the service made for the groups (the service's group_lb_crud rows) */
  groupBalancers: { group: string; current: boolean; name: string; state: string }[];
  launchTemplates: { id: string; name: string; description: string | null; default_version: number; latest_version: number }[];
  launchVersions: (Record<string, unknown> & { launch_template_id: string; version_number: number })[];
  policies: { id: string; autoscaling_group_id: string; metric_name: string; threshold: number }[];
  profiles: { id: string; cpu_max: number; ram_max: number }[];
  instances: {
    instance_id: string;
    autoscaling_group_id: string | null;
    termination_requested: string | null;
    lifecycle_state: string;
    protected_from_scale_in: boolean;
    termination_time: string | null;
    status: string;
    health_status: string;
    replacement_of: string | null;
    launch_template_version: number;
    rebalance_recommended_at: string | null;
  }[];
  hooks: { id: string; autoscaling_group_id: string; name: string; transition: string; default_result: string; heartbeat_timeout: number; notification_target_id: string | null; notification_metadata: string | null }[];
  actions: { id: string; instance_id: string; lifecycle_hook_name: string; result: string | null; completed_by: string | null; expires_at: string }[];
  targets: ({ id: string; name: string; type: string; url: string | null; secret: string | null } & Record<string, unknown>)[];
  groupNotifications: { autoscaling_group_id: string; notification_target_id: string; events: string[] }[];
  activities: { autoscaling_group_id: string; activity: string; status: string; cause: string }[];
  /** [target name, event] of every notification the mock "sent" */
  sent: [string, string][];
  lbAttachments: { id: string; autoscaling_group_id: string; pool_id: string; protocol_port: number; subnet_id: string | null; deregistration_delay: number; state: string }[];
  lbMembers: { attachment_id: string; instance_id: string; state: string }[];
  /** the fake ovirt-provider-ovn */
  provider: { pools: { id: string; name: string }[]; subnets: { id: string; name: string }[]; security_groups: { id: string; name: string }[]; certificates: { id: string; name: string }[] };
  engineNetworks: { id: string; name: string; external?: boolean }[];
  engineVnicProfiles: { id: string; name: string; network?: string }[];
  engineAffinityGroups: { id: string; name: string; cluster?: string; rule?: string; enforcing?: boolean }[];
  /** vNIC profiles of the groups (the service's network_crud rows) */
  groupProfiles: { group: string; nic: string; network_id: string; vnic_profile_id: string; name: string; security_group_ids: string[] | null; current: boolean }[];
  instanceRefreshes: {
    id: string;
    autoscaling_group_id: string;
    status: string;
    status_reason: string | null;
    desired_configuration: { launch_template_id: string; launch_template_version: string } | null;
    rollback_configuration: { launch_template_id: string; launch_template_version: string } | null;
    preferences: {
      min_healthy_percentage: number;
      max_healthy_percentage: number;
      instance_warmup: number;
      skip_matching: boolean;
      checkpoint_percentages: number[] | null;
      checkpoint_delay: number;
      auto_rollback: boolean;
      scale_in_protected_instances: string;
    };
  }[];
}

export async function mockState(token: string): Promise<MockState> {
  return (await fetch(`${MOCK_URL}/__mock/sessions/${token}/state`)).json();
}

export interface CallLog {
  calls: Record<string, number>;
  violations: { op: string; token?: string; kind: string; status?: number; errors: string[] }[];
  operations: { api: string; operationId: string; method: string; path: string }[];
}

export async function callLog(): Promise<CallLog> {
  return (await fetch(`${MOCK_URL}/__mock/calls`)).json();
}
