// Control of the mock backend from the tests.
export const MOCK_URL = 'http://127.0.0.1:9000';

export type Scenario = 'default' | 'empty' | 'dwh' | 'standby';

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
 * "engine:listInstanceTypes" ... (the fake engine, see mock-backend/src/server.ts).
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
    scaling_mode: string;
    tags: Record<string, string>;
    launch_template_id: string;
    launch_template_version: string;
  }[];
  launchTemplates: { id: string; name: string; description: string | null; default_version: number; latest_version: number }[];
  launchVersions: (Record<string, unknown> & { launch_template_id: string; version_number: number })[];
  policies: { id: string; autoscaling_group_id: string; metric_name: string; threshold: number }[];
  profiles: { id: string; cpu_max: number; ram_max: number }[];
  instances: { instance_id: string; autoscaling_group_id: string | null; termination_requested: string | null }[];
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
