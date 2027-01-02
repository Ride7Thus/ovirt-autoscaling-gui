import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildMock } from '../src/server';

let mock: FastifyInstance;
const auth = { 'x-auth-token': 'tok' };

beforeAll(async () => {
  mock = buildMock({ staticToken: 'tok' });
  await mock.ready();
});
afterAll(() => mock.close());

const get = (url: string, headers: Record<string, string> = auth) => mock.inject({ method: 'GET', url: `/autoscaling${url}`, headers });
const send = (method: 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
  mock.inject({ method, url: `/autoscaling${url}`, headers: { ...auth, ...(body ? { 'content-type': 'application/json' } : {}) }, payload: body ? JSON.stringify(body) : undefined });

async function groupId(name: string): Promise<string> {
  return ((await get('/v2/groups')).json() as { id: string; name: string }[]).find((g) => g.name === name)!.id;
}

async function violations() {
  return (await mock.inject({ method: 'GET', url: '/__mock/calls' })).json().violations as unknown[];
}

describe('mock backend', () => {
  it('needs a token, accepts it as Bearer too', async () => {
    expect((await get('/v2/groups', {})).statusCode).toBe(401);
    expect((await get('/v2/groups', { authorization: 'Bearer tok' })).statusCode).toBe(200);
    expect((await get('/healthz', {})).statusCode).toBe(200);
  });
  it('logs in with POST /v2/tokens', async () => {
    const bad = await mock.inject({ method: 'POST', url: '/autoscaling/v2/tokens', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ username: 'admin@internal', password: 'wrong' }) });
    expect(bad.statusCode).toBe(401);
    const good = await mock.inject({ method: 'POST', url: '/autoscaling/v2/tokens', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ username: 'admin@internal', password: 'x' }) });
    expect(good.statusCode).toBe(201);
    expect((await get('/v2/info', { 'x-auth-token': good.json().token })).json()).toMatchObject({
      metrics_source: 'prometheus',
      engine_user: 'ovirt-autoscaling@internal',
      controller: { leader: true },
    });
  });
  it('rejects requests outside the contract with 422 and a list', async () => {
    const r = await send('POST', '/v2/cluster-profiles', { cpu_max: 0, ram_max: 8 });
    expect(r.statusCode).toBe(422);
    expect(Array.isArray(r.json().detail)).toBe(true);
  });
  it('checks sizes and the cooldown of set-desired-capacity', async () => {
    const web = await groupId('web-frontend');
    expect((await send('POST', `/v2/groups/${web}/set-desired-capacity`, { desired_capacity: 11 })).statusCode).toBe(422);
    expect((await send('POST', `/v2/groups/${web}/set-desired-capacity`, { desired_capacity: 4, honor_cooldown: true })).statusCode).toBe(409);
    const r = await send('POST', `/v2/groups/${web}/set-desired-capacity`, { desired_capacity: 4 });
    expect(r.json().desired_capacity).toBe(4);
    const legacy = await groupId('legacy-api');
    expect((await send('POST', `/v2/groups/${legacy}/set-desired-capacity`, { desired_capacity: 1 })).statusCode).toBe(409);
  });
  it('suspends and resumes processes like the service', async () => {
    const batch = await groupId('batch-workers');
    const suspend = (body: unknown) => send('POST', `/v2/groups/${batch}/suspend-processes`, body);
    const names = (r: { json: () => unknown }) => (r.json() as { suspended_processes: { process: string; reason: string | null }[] }).suspended_processes.map((p) => [p.process, p.reason]);
    expect((await suspend({ processes: ['Launch'] })).statusCode).toBe(422);
    expect(names(await suspend({ processes: ['ReplaceUnhealthy'], reason: 'etcd' }))).toEqual([['ReplaceUnhealthy', 'etcd']]);
    // none given: all; one suspended already keeps its reason
    expect(names(await suspend({}))).toEqual([['HealthCheck', null], ['ReplaceUnhealthy', 'etcd']]);
    expect(names(await send('POST', `/v2/groups/${batch}/resume-processes`, { processes: ['HealthCheck'] }))).toEqual([['ReplaceUnhealthy', 'etcd']]);
    expect(names(await send('POST', `/v2/groups/${batch}/resume-processes`, {}))).toEqual([]);
    const legacy = await groupId('legacy-api');
    expect((await send('POST', `/v2/groups/${legacy}/suspend-processes`, {})).statusCode).toBe(409);
  });
  it('terminates an instance, lowering desired capacity down to min_size', async () => {
    const k8s = await groupId('k8s-workers');
    const instances = (await get(`/v2/groups/${k8s}/instances`)).json() as { instance_id: string; status: string }[];
    const serving = instances.filter((i) => i.status === 'up');
    const r = await send('DELETE', `/v2/instances/${serving[0].instance_id}?decrement_desired_capacity=true`);
    expect(r.statusCode).toBe(202);
    // gracefully: the termination notice of the group (300 s) first
    expect(r.json()).toMatchObject({ status: 'terminating', termination_requested: 'drain', lifecycle_state: 'InService:TerminationNotice' });
    expect(r.json().termination_time).toMatch(/Z$/);
    expect((await get(`/v2/groups/${k8s}`)).json().desired_capacity).toBe(1);
    expect((await send('DELETE', `/v2/instances/${serving[1].instance_id}?decrement_desired_capacity=true`)).statusCode).toBe(409);
    const forced = await send('DELETE', `/v2/instances/${serving[1].instance_id}?force=true`);
    expect(forced.json()).toMatchObject({ termination_requested: 'immediate', lifecycle_state: 'Terminating:Proceed', termination_time: null });
  });
  it('refuses to delete a profile in use', async () => {
    const profiles = (await get('/v2/cluster-profiles')).json() as { id: string }[];
    const r = await send('DELETE', `/v2/cluster-profiles/${profiles[0].id}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().detail).toMatch(/web-frontend/);
    expect((await send('DELETE', `/v2/cluster-profiles/${profiles[2].id}`)).statusCode).toBe(204);
  });
  it('needs policies of the minimum evaluation period', async () => {
    const web = await groupId('web-frontend');
    const policy = { metric_name: 'cpu', comparison_operator: '>', threshold: 90, evaluation_period: 1, adjustment_value: 1 };
    expect((await send('POST', `/v2/groups/${web}/policies`, policy)).statusCode).toBe(201);
    const dwh = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'dwh' } })).json().token;
    const id = ((await get('/v2/groups', { 'x-auth-token': dwh })).json() as { id: string; name: string }[]).find((g) => g.name === 'web-frontend')!.id;
    const r = await mock.inject({ method: 'POST', url: `/autoscaling/v2/groups/${id}/policies`, headers: { 'x-auth-token': dwh, 'content-type': 'application/json' }, payload: JSON.stringify(policy) });
    expect(r.statusCode).toBe(422);
    expect(r.json().detail).toMatch(/at least 2 minutes/);
    const requests = await send('POST', `/v2/groups/${web}/policies`, { ...policy, metric_name: 'cpu_requests' });
    expect(requests.statusCode).toBe(422);
  });
  it('keeps group names unique', async () => {
    const batch = await groupId('batch-workers');
    const taken = await send('PATCH', `/v2/groups/${batch}`, { name: 'web-frontend' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().detail).toBe('An autoscaling group named web-frontend exists');
    const deleting = await send('PATCH', `/v2/groups/${batch}`, { name: 'legacy-api' });
    expect(deleting.json().detail).toBe('An autoscaling group named legacy-api exists (being deleted)');
    expect((await send('PATCH', `/v2/groups/${batch}`, { name: 'batch-workers', max_size: 9 })).statusCode).toBe(200);
    const groups = (await get('/v2/groups')).json() as Record<string, unknown>[];
    expect(groups.some((g) => 'kubernetes_node' in g)).toBe(false);
  });
  it('answers 404 with a body for unknown ids', async () => {
    const r = await get('/v2/groups/00000000-0000-4000-8000-000000000000');
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ detail: 'Group not found' });
  });
  it('injects faults', async () => {
    await mock.inject({ method: 'POST', url: '/__mock/sessions/tok/faults', payload: { op: 'asg:list_groups', status: 502, message: 'down' } });
    expect((await get('/v2/groups')).statusCode).toBe(502);
    expect((await get('/v2/groups')).statusCode).toBe(200);
  });
  it('serves the fake engine', async () => {
    const r = await mock.inject({ method: 'GET', url: '/engine/ovirt-engine/api/templates', headers: { authorization: 'Bearer tok' } });
    expect(r.json().template[0].name).toBe('Blank');
    expect((await mock.inject({ method: 'GET', url: '/engine/ovirt-engine/api/vms?follow=nics', headers: { authorization: 'Bearer tok' } })).statusCode).toBe(400);
  });
  it('kept every answer inside the contract', async () => {
    // the requests outside the contract above (a profile, a policy on cpu_requests, a
    // process that does not exist) are recorded; every answer fits it
    const v = (await violations()) as { kind: string }[];
    expect(v.filter((x) => x.kind === 'response')).toEqual([]);
    expect(v.filter((x) => x.kind === 'request')).toHaveLength(3);
  });
});

describe('launch templates', () => {
  let tok = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    mock.inject({
      method,
      url: `/autoscaling${url}`,
      headers: { 'x-auth-token': tok, ...(body ? { 'content-type': 'application/json' } : {}) },
      payload: body ? JSON.stringify(body) : undefined,
    });
  const template = async (name: string) => ((await call('GET', '/v2/launch-templates')).json() as { id: string; name: string }[]).find((x) => x.name === name)!.id;
  const versions = async (id: string) => ((await call('GET', `/v2/launch-templates/${id}/versions`)).json() as { version_number: number }[]).map((v) => v.version_number);

  beforeAll(async () => {
    tok = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'default' } })).json().token;
  });

  it('resolves $Default and $Latest; lists versions newest first', async () => {
    const web = await template('web-frontend');
    expect((await call('GET', `/v2/launch-templates/${web}`)).json()).toMatchObject({ default_version: 2, latest_version: 3 });
    expect((await call('GET', `/v2/launch-templates/${web}/versions/%24Latest`)).json().version_number).toBe(3);
    expect((await call('GET', `/v2/launch-templates/${web}/versions/$Default`)).json()).toMatchObject({ version_number: 2, cpu: 4, memory_gb: 8, init_kind: 'cloud_init' });
    expect(await versions(web)).toEqual([3, 2, 1]);
    expect((await call('GET', `/v2/launch-templates/${web}/versions/7`)).statusCode).toBe(404);
  });

  it('makes a version from a source version; a static address is a warning', async () => {
    const web = await template('web-frontend');
    const v1 = (await call('GET', `/v2/launch-templates/${web}/versions/1`)).json();
    const r = await call('POST', `/v2/launch-templates/${web}/versions`, {
      source_version: 1,
      memory_gb: 12,
      initialization: { custom_script: '#cloud-config\nhostname: {{ vm_name }}\n', nic_configurations: [{ name: 'eth0', boot_protocol: 'static', address: '10.0.0.5', netmask: '255.255.255.0' }] },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ version_number: 4, template_id: v1.template_id, memory_gb: 12, vnic_profiles: v1.vnic_profiles, tags: { tier: 'web' }, lifecycle_helper: true });
    expect(r.json().warnings).toEqual([expect.stringMatching(/static address 10\.0\.0\.5/)]);
    expect((await call('GET', `/v2/launch-templates/${web}`)).json()).toMatchObject({ default_version: 2, latest_version: 4 });
  });

  it('checks a new version against the engine', async () => {
    const web = await template('web-frontend');
    const bad = async (body: unknown, detail: RegExp) => {
      const r = await call('POST', `/v2/launch-templates/${web}/versions`, { source_version: 2, ...(body as object) });
      expect(r.statusCode).toBe(422);
      expect(JSON.stringify(r.json().detail)).toMatch(detail);
    };
    await bad({ template_id: '00000000-0000-4000-8000-000000000000' }, /Not found in the engine: template/);
    await bad({ disk_size_gb: 10 }, /disks only grow/);
    await bad({ instance_type_id: '00000000-0000-4000-8000-000000000001' }, /together with instance_type_id/);
    await bad({ initialization: { custom_script: 'echo {{ hostname }}' } }, /unknown placeholder\(s\) hostname/);
    await bad({ initialization: { custom_script: '- a list' } }, /YAML mapping/);
    const k8s = await template('k8s-node');
    const r = await call('POST', `/v2/launch-templates/${k8s}/versions`, {
      source_version: 1,
      initialization: { custom_script: JSON.stringify({ storage: { files: [{ path: '/etc/hostname' }] } }) },
    });
    expect(r.json().detail).toMatch(/must not write \/etc\/hostname/);
  });

  it('keeps the versions groups and instances use', async () => {
    const web = await template('web-frontend');
    const del = (n: number) => call('DELETE', `/v2/launch-templates/${web}/versions/${n}`);
    expect((await del(2)).json().detail).toMatch(/default version cannot be deleted/);
    expect((await del(4)).json().detail).toMatch(/latest version cannot be deleted/);
    expect((await del(1)).json().detail).toMatch(/Instances were created with version 1/);
    expect((await del(3)).statusCode).toBe(204);
    expect(await versions(web)).toEqual([4, 2, 1]);
    expect((await call('DELETE', `/v2/launch-templates/${web}`)).json().detail).toMatch(/used by autoscaling group\(s\): web-frontend/);
  });

  it('launches groups from existing versions; sysprep names are short', async () => {
    const groups = (await call('GET', '/v2/groups')).json() as { id: string; name: string; launch_template_id: string; cluster_configuration_profile_id: string }[];
    const g = groups.find((x) => x.name === 'k8s-workers')!;
    const r = await call('PATCH', `/v2/groups/${g.id}`, { launch_template_version: '9' });
    expect(r.statusCode).toBe(422);
    expect(r.json().detail).toMatch(/has no version 9/);
    const win = await template('windows-iis');
    const group = { name: 'iis', launch_template_id: win, cluster_configuration_profile_id: g.cluster_configuration_profile_id, min_size: 0, max_size: 2, desired_capacity: 0 };
    expect((await call('POST', '/v2/groups', { ...group, naming_template: 'iis-frontend' })).json().detail).toMatch(/naming_template may have at most 8/);
    const created = await call('POST', '/v2/groups', { ...group, naming_template: 'iis' });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ launch_template_version: '$Default' });
    expect((await call('DELETE', `/v2/launch-templates/${win}`)).statusCode).toBe(409);
  });

  it('answers inside the contract', async () => {
    const v = (await violations()) as { kind: string; token?: string }[];
    expect(v.filter((x) => x.token === tok)).toEqual([]);
  });
});

describe('lifecycle', () => {
  let tok = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
    mock.inject({
      method,
      url: `/autoscaling${url}`,
      headers: { 'x-auth-token': tok, ...(body ? { 'content-type': 'application/json' } : {}) },
      payload: body ? JSON.stringify(body) : undefined,
    });
  const group = async (name: string) => ((await call('GET', '/v2/groups')).json() as { id: string; name: string }[]).find((g) => g.name === name)!.id;
  type Inst = { instance_id: string; lifecycle_state: string; status: string; protected_from_scale_in: boolean };
  const instances = async (gid: string) => (await call('GET', `/v2/groups/${gid}/instances`)).json() as Inst[];
  const state = async () => (await mock.inject({ method: 'GET', url: `/__mock/sessions/${tok}/state` })).json();

  beforeAll(async () => {
    tok = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'default' } })).json().token;
  });

  it('extends the wait of an instance by its heartbeat', async () => {
    const batch = await group('batch-workers');
    const [waiting] = (await instances(batch)).filter((i) => i.lifecycle_state === 'Pending:Wait');
    const url = `/v2/instances/${waiting.instance_id}/record-lifecycle-action-heartbeat`;
    const [before] = (await call('GET', `/v2/instances/${waiting.instance_id}/lifecycle-actions`)).json();
    const r = await call('POST', url, {});
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ lifecycle_hook_name: 'register-cmdb', result: null });
    expect(r.json().expires_at >= before.expires_at).toBe(true);
    expect((await call('POST', url, { lifecycle_hook_name: 'other' })).statusCode).toBe(404);
    const web = await group('web-frontend');
    const inService = (await instances(web)).find((i) => i.lifecycle_state === 'InService')!;
    expect((await call('POST', `/v2/instances/${inService.instance_id}/record-lifecycle-action-heartbeat`, {})).statusCode).toBe(404);
  });

  it('completes the action an instance waits for; it goes in service', async () => {
    const batch = await group('batch-workers');
    const [waiting] = (await instances(batch)).filter((i) => i.lifecycle_state === 'Pending:Wait');
    const actions = (await call('GET', `/v2/instances/${waiting.instance_id}/lifecycle-actions`)).json();
    expect(actions).toEqual([expect.objectContaining({ lifecycle_hook_name: 'register-cmdb', result: null })]);
    expect(actions[0].token).toBeUndefined();
    const r = await call('POST', `/v2/instances/${waiting.instance_id}/complete-lifecycle-action`, { result: 'CONTINUE' });
    expect(r.json()).toMatchObject({ result: 'CONTINUE', completed_by: 'api' });
    expect((await call('GET', `/v2/instances/${waiting.instance_id}`)).json()).toMatchObject({ lifecycle_state: 'InService', provisioned: true });
    expect((await call('POST', `/v2/instances/${waiting.instance_id}/complete-lifecycle-action`, { result: 'CONTINUE' })).statusCode).toBe(404);
  });

  it('keeps hooks, sends a test notification, completes open actions of a removed hook', async () => {
    const k8s = await group('k8s-workers');
    const hooks = (await call('GET', `/v2/groups/${k8s}/lifecycle-hooks`)).json() as { id: string; name: string; notification_target_id: string }[];
    expect(hooks.map((h) => h.name)).toEqual(['drain-node']);
    const body = { name: 'drain-node', transition: 'autoscaling:EC2_INSTANCE_LAUNCHING', notification_target_id: hooks[0].notification_target_id };
    expect((await call('POST', `/v2/groups/${k8s}/lifecycle-hooks`, body)).statusCode).toBe(409);
    const created = await call('POST', `/v2/groups/${k8s}/lifecycle-hooks`, { ...body, name: 'join-cluster' });
    expect(created.json()).toMatchObject({ default_result: 'ABANDON', heartbeat_timeout: 3600 });
    expect((await state()).sent).toEqual([['asg-events', 'autoscaling:TEST_NOTIFICATION']]);
    const draining = (await instances(k8s)).find((i) => i.lifecycle_state === 'Terminating:Wait')!;
    expect((await call('DELETE', `/v2/lifecycle-hooks/${hooks[0].id}`)).statusCode).toBe(204);
    expect((await call('GET', `/v2/instances/${draining.instance_id}`)).json().lifecycle_state).toBe('Terminating:Proceed');
    const [action] = (await call('GET', `/v2/instances/${draining.instance_id}/lifecycle-actions`)).json();
    expect(action).toMatchObject({ result: 'CONTINUE', completed_by: 'hook deleted', lifecycle_hook_id: null });
  });

  it('keeps the secret of a target to itself; a target in use stays', async () => {
    const targets = (await call('GET', '/v2/notification-targets')).json() as { id: string; name: string; secret_set: boolean; used_by: string[] }[];
    const hooks = targets.find((x) => x.name === 'ops-webhook')!;
    expect(hooks).toMatchObject({ secret_set: true, used_by: ['lifecycle hook web-frontend/configure', 'lifecycle hook web-frontend/save-logs', 'notifications of web-frontend'] });
    expect(JSON.stringify(targets)).not.toMatch(/hmac-key/);
    expect((await call('DELETE', `/v2/notification-targets/${hooks.id}`)).statusCode).toBe(409);
    expect((await call('PATCH', `/v2/notification-targets/${hooks.id}`, { secret: '' })).json().secret_set).toBe(false);
    expect((await call('POST', '/v2/notification-targets', { name: 'x', type: 'amqp', url: 'amqp://u:p@rabbit/' })).statusCode).toBe(422);
    const rabbit = targets.find((x) => x.name === 'legacy-rabbit')!;
    expect((await call('POST', `/v2/notification-targets/${rabbit.id}/test`)).json()).toEqual({ delivered: false, error: expect.stringMatching(/Connection refused/) });
    expect((await call('DELETE', `/v2/notification-targets/${rabbit.id}`)).statusCode).toBe(204);
  });

  it('detaches an instance in service only; protects one', async () => {
    const web = await group('web-frontend');
    const all = await instances(web);
    const notice = all.find((i) => i.lifecycle_state === 'InService:TerminationNotice')!;
    expect((await call('POST', `/v2/instances/${notice.instance_id}/detach`, {})).statusCode).toBe(409);
    const serving = all.filter((i) => i.lifecycle_state === 'InService');
    const p = await call('POST', `/v2/instances/${serving[0].instance_id}/set-protection`, { protected_from_scale_in: true });
    expect(p.json().protected_from_scale_in).toBe(true);
    const r = await call('POST', `/v2/instances/${serving[0].instance_id}/detach`, { decrement_desired_capacity: true });
    expect(r.statusCode).toBe(200);
    expect((await call('GET', `/v2/groups/${web}`)).json().desired_capacity).toBe(2);
    expect((await call('GET', `/v2/instances/${serving[0].instance_id}`)).statusCode).toBe(404);
    const activities = (await call('GET', `/v2/groups/${web}/activities?limit=2`)).json() as { activity: string; status: string }[];
    expect(activities).toHaveLength(2);
    expect(activities[0]).toMatchObject({ activity: 'detach', status: 'Successful' });
  });

  it('notifies a target of the events of a group', async () => {
    const batch = await group('batch-workers');
    const target = ((await call('GET', '/v2/notification-targets')).json() as { id: string; name: string }[]).find((x) => x.name === 'alerts-sns')!;
    const r = await call('PUT', `/v2/groups/${batch}/notifications/${target.id}`, { events: ['autoscaling:EC2_INSTANCE_LAUNCH_ERROR', 'autoscaling:EC2_INSTANCE_LAUNCH'] });
    expect(r.json().events).toEqual(['autoscaling:EC2_INSTANCE_LAUNCH', 'autoscaling:EC2_INSTANCE_LAUNCH_ERROR']);
    expect((await call('GET', `/v2/groups/${batch}/notifications`)).json()).toHaveLength(1);
    expect((await call('DELETE', `/v2/groups/${batch}/notifications/${target.id}`)).statusCode).toBe(204);
    expect((await call('DELETE', `/v2/groups/${batch}/notifications/${target.id}`)).statusCode).toBe(404);
  });

  it('gives the metadata of an instance in the paths of AWS', async () => {
    const web = await group('web-frontend');
    const all = await instances(web);
    const notice = all.find((i) => i.lifecycle_state === 'InService:TerminationNotice')!;
    const meta = (await call('GET', `/v2/instances/${notice.instance_id}/metadata`)).json();
    expect(meta.autoscaling).toEqual({ 'group-name': 'web-frontend', 'target-lifecycle-state': 'Terminated' });
    expect(meta.spot['termination-time']).toBe(meta.spot['instance-action'].time);
    expect(meta.tags['aws:autoscaling:groupName']).toBe('web-frontend');
    expect(meta.lifecycle['complete-url']).toMatch(new RegExp(`/v2/instances/${notice.instance_id}/complete-lifecycle-action$`));
    const serving = all.find((i) => i.lifecycle_state === 'InService')!;
    const quiet = (await call('GET', `/v2/instances/${serving.instance_id}/metadata`)).json();
    expect(quiet.autoscaling['target-lifecycle-state']).toBe('InService');
    expect(quiet.spot).toBeUndefined();
    expect((await call('GET', '/v2/instances/00000000-0000-4000-8000-000000000000/metadata')).statusCode).toBe(404);
  });

  it('answers inside the contract', async () => {
    const v = (await violations()) as { kind: string; token?: string }[];
    expect(v.filter((x) => x.token === tok)).toEqual([]);
  });
});

describe('load balancing', () => {
  let tok = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    mock.inject({
      method,
      url: `/autoscaling${url}`,
      headers: { 'x-auth-token': tok, ...(body ? { 'content-type': 'application/json' } : {}) },
      payload: body ? JSON.stringify(body) : undefined,
    });
  const group = async (name: string) => ((await call('GET', '/v2/groups')).json() as { id: string; name: string }[]).find((g) => g.name === name)!.id;
  type Inst = { instance_id: string; lifecycle_state: string; status: string; health_status: string; replacement_of: string | null; provisioned_at: string | null };
  const instances = async (gid: string) => (await call('GET', `/v2/groups/${gid}/instances`)).json() as Inst[];
  const pool = async (name: string) => {
    const st = (await mock.inject({ method: 'GET', url: `/__mock/sessions/${tok}/state` })).json();
    return st.provider.pools.find((p: { name: string }) => p.name === name) as { id: string; members: unknown[] };
  };

  beforeAll(async () => {
    tok = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'default' } })).json().token;
  });

  it('lists the pools of a group with their members', async () => {
    const api = await group('orders-api');
    const [a] = (await call('GET', `/v2/groups/${api}/load-balancers`)).json();
    expect(a).toMatchObject({ protocol_port: 8080, deregistration_delay: 120, state: 'Added', members: { InService: 2 } });
    const members = (await call('GET', `/v2/load-balancer-attachments/${a.id}/members`)).json() as { address: string; operating_status: string }[];
    expect(members.map((m) => m.operating_status).sort()).toEqual(['ERROR', 'ONLINE']);
    expect(members.every((m) => m.address.startsWith('10.20.0.'))).toBe(true);
  });

  it('attaches a pool: the instances in service are registered, NICs are checked', async () => {
    const web = await group('web-frontend');
    const webPool = await pool('web-pool');
    const r = await call('POST', `/v2/groups/${web}/load-balancers`, { pool_id: webPool.id, protocol_port: 80 });
    expect(r.statusCode).toBe(201);
    // the version 2 of web-frontend has a NIC on prod-frontend, the network of the VIP subnet
    expect(r.json()).toMatchObject({ warnings: [], members: { InService: 4 }, deregistration_delay: 300 });
    expect((await call('POST', `/v2/groups/${web}/load-balancers`, { pool_id: webPool.id, protocol_port: 80 })).statusCode).toBe(409);
    const apiPool = await pool('api-admin-pool');
    const other = await call('POST', `/v2/groups/${web}/load-balancers`, { pool_id: apiPool.id, protocol_port: 9090 });
    expect(other.json().warnings[0]).toMatch(/no NIC on network prod-backend \(NICs on: prod-frontend\)/);
    expect((await call('POST', `/v2/groups/${web}/load-balancers`, { pool_id: '00000000-0000-4000-8000-000000000000', protocol_port: 80 })).statusCode).toBe(422);
  });

  it('changes the delay, then drains the members when the pool is detached', async () => {
    const web = await group('web-frontend');
    const [a] = (await call('GET', `/v2/groups/${web}/load-balancers`)).json();
    expect((await call('PATCH', `/v2/load-balancer-attachments/${a.id}`, { deregistration_delay: 30 })).json().deregistration_delay).toBe(30);
    const r = await call('DELETE', `/v2/load-balancer-attachments/${a.id}`);
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ state: 'Removing', members: { Draining: 4 } });
    expect((await call('PATCH', `/v2/load-balancer-attachments/${a.id}`, { deregistration_delay: 60 })).statusCode).toBe(409);
  });

  it('sets the health of an instance in service', async () => {
    const api = await group('orders-api');
    const all = await instances(api);
    const sick = all.find((i) => i.health_status === 'Unhealthy')!;
    // its replacement has started
    expect(all.find((i) => i.replacement_of === sick.instance_id)).toMatchObject({ lifecycle_state: 'Pending' });
    expect((await call('POST', `/v2/instances/${sick.instance_id}/set-health`, { health_status: 'Healthy' })).statusCode).toBe(409);
    const healthy = all.find((i) => i.lifecycle_state === 'InService' && i.health_status === 'Healthy')!;
    const r = await call('POST', `/v2/instances/${healthy.instance_id}/set-health`, { health_status: 'Unhealthy' });
    expect(r.json()).toMatchObject({ health_status: 'Unhealthy', health_status_reason: 'Set via the API' });
    expect((await call('POST', `/v2/instances/${healthy.instance_id}/set-health`, { health_status: 'Healthy' })).json()).toMatchObject({ health_status: 'Healthy', health_status_reason: null });
    const standby = all.find((i) => i.lifecycle_state === 'Standby')!;
    expect((await call('POST', `/v2/instances/${standby.instance_id}/set-health`, { health_status: 'Unhealthy' })).statusCode).toBe(409);
  });

  it('moves an instance to standby and back', async () => {
    const api = await group('orders-api');
    const all = await instances(api);
    const healthy = all.find((i) => i.lifecycle_state === 'InService' && i.health_status === 'Healthy')!;
    // at min_size 1 with desired 2: one decrement is allowed
    const r = await call('POST', `/v2/instances/${healthy.instance_id}/enter-standby`, { decrement_desired_capacity: true });
    expect(r.json()).toMatchObject({ status: 'standby', lifecycle_state: 'EnteringStandby' });
    expect((await call('GET', `/v2/groups/${api}`)).json().desired_capacity).toBe(1);
    expect((await call('POST', `/v2/instances/${healthy.instance_id}/exit-standby`)).statusCode).toBe(409);
    const standby = all.find((i) => i.lifecycle_state === 'Standby')!;
    const back = await call('POST', `/v2/instances/${standby.instance_id}/exit-standby`);
    expect(back.json()).toMatchObject({ status: 'up', lifecycle_state: 'Pending', health_status: 'Healthy' });
    expect((await call('GET', `/v2/groups/${api}`)).json().desired_capacity).toBe(2);
    const kinds = ((await call('GET', `/v2/groups/${api}/activities?limit=2`)).json() as { activity: string }[]).map((x) => x.activity);
    expect(kinds).toEqual(['exit_standby', 'enter_standby']);
  });

  it('detaches an instance with members: Detaching while they drain', async () => {
    const api = await group('orders-api');
    const sick = (await instances(api)).find((i) => i.health_status === 'Unhealthy')!;
    const r = await call('POST', `/v2/instances/${sick.instance_id}/detach`, {});
    expect(r.json()).toMatchObject({ status: 'detaching', lifecycle_state: 'Detaching' });
    expect((await call('DELETE', `/v2/instances/${sick.instance_id}`)).statusCode).toBe(409);
  });

  it('keeps the maintenance policy valid; null removes it', async () => {
    const api = await group('orders-api');
    const bad = await call('PATCH', `/v2/groups/${api}`, { instance_maintenance_policy: { min_healthy_percentage: 100, max_healthy_percentage: 100 } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().detail[0].msg).toMatch(/cannot both be 100/);
    const r = await call('PATCH', `/v2/groups/${api}`, { instance_maintenance_policy: null, health_check_grace_period: null });
    expect(r.json()).toMatchObject({ instance_maintenance_policy: null, health_check_grace_period: 300 });
  });

  it('answers inside the contract', async () => {
    const v = (await violations()) as { kind: string; token?: string }[];
    expect(v.filter((x) => x.token === tok)).toEqual([]);
  });
});

describe('instance refresh', () => {
  let tok = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    mock.inject({
      method,
      url: `/autoscaling${url}`,
      headers: { 'x-auth-token': tok, ...(body ? { 'content-type': 'application/json' } : {}) },
      payload: body ? JSON.stringify(body) : undefined,
    });
  type Group = { id: string; name: string; launch_template_id: string; launch_template_version: string; max_instance_lifetime: number | null };
  const group = async (name: string) => ((await call('GET', '/v2/groups')).json() as Group[]).find((g) => g.name === name)!;
  const refreshes = async (gid: string) => (await call('GET', `/v2/groups/${gid}/instance-refreshes`)).json() as { id: string; status: string }[];

  beforeAll(async () => {
    tok = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'default' } })).json().token;
  });

  it('lists the refreshes of a group, the newest first; the group launch template is locked', async () => {
    const web = await group('web-frontend');
    expect((await refreshes(web.id)).map((r) => r.status)).toEqual(['InProgress', 'Successful']);
    const busy = await call('POST', `/v2/groups/${web.id}/instance-refreshes`, {});
    expect(busy.statusCode).toBe(409);
    const locked = await call('PATCH', `/v2/groups/${web.id}`, { launch_template_version: '1' });
    expect(locked.statusCode).toBe(409);
    expect(locked.json().detail).toMatch(/cannot change until it ends/);
    const old = ((await call('GET', `/v2/groups/${web.id}/instances`)).json() as { launch_template_version: number; rebalance_recommended_at: string | null }[]).filter(
      (i) => i.launch_template_version === 1,
    );
    expect(old.map((i) => i.rebalance_recommended_at)).toEqual(['2026-12-20T13:41:00Z']);
  });

  it('starts a refresh with the defaults of the group resolved; desired configuration is set on the group', async () => {
    const batch = await group('batch-workers');
    const bad = await call('POST', `/v2/groups/${batch.id}/instance-refreshes`, { preferences: { checkpoint_percentages: [50, 90] } });
    expect(bad.json().detail[0].msg).toMatch(/last of checkpoint_percentages must be 100/);
    const noConfig = await call('POST', `/v2/groups/${batch.id}/instance-refreshes`, { preferences: { auto_rollback: true } });
    expect(noConfig.json().detail[0].msg).toMatch(/auto_rollback needs desired_configuration/);
    const missing = await call('POST', `/v2/groups/${batch.id}/instance-refreshes`, { desired_configuration: { launch_template_id: batch.launch_template_id, launch_template_version: '9' } });
    expect(missing.statusCode).toBe(422);
    const halfway = await call('POST', `/v2/groups/${batch.id}/instance-refreshes`, { preferences: { max_healthy_percentage: 200 } });
    expect(halfway.json().detail).toMatch(/exceed min_healthy_percentage by at most 100/);
    const r = await call('POST', `/v2/groups/${batch.id}/instance-refreshes`, {
      desired_configuration: { launch_template_id: batch.launch_template_id, launch_template_version: '2' },
      preferences: { auto_rollback: true, checkpoint_percentages: [50, 100] },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({
      status: 'Pending',
      desired_configuration: { launch_template_version: '2' },
      rollback_configuration: { launch_template_version: '1' },
      preferences: { min_healthy_percentage: 90, max_healthy_percentage: 100, instance_warmup: 300, checkpoint_delay: 3600, scale_in_protected_instances: 'Ignore' },
    });
    expect((await group('batch-workers')).launch_template_version).toBe('2');
    const back = await call('POST', `/v2/instance-refreshes/${r.json().id}/rollback`);
    expect(back.json()).toMatchObject({ status: 'RollbackInProgress', status_reason: 'Rollback requested via the API' });
    expect((await group('batch-workers')).launch_template_version).toBe('1');
    expect((await call('POST', `/v2/instance-refreshes/${r.json().id}/cancel`)).statusCode).toBe(409);
  });

  it('cancels: Pending at once, InProgress via Cancelling; no rollback without a desired configuration', async () => {
    const web = await group('web-frontend');
    const [active] = await refreshes(web.id);
    const noBack = await call('POST', `/v2/instance-refreshes/${active.id}/rollback`);
    expect(noBack.statusCode).toBe(409);
    expect(noBack.json().detail).toMatch(/nothing to roll back to/);
    expect((await call('POST', `/v2/instance-refreshes/${active.id}/cancel`)).json()).toMatchObject({ status: 'Cancelling' });
    const k8s = await group('k8s-workers');
    const r = (await call('POST', `/v2/groups/${k8s.id}/instance-refreshes`, {})).json();
    expect((await call('POST', `/v2/instance-refreshes/${r.id}/cancel`)).json()).toMatchObject({ status: 'Cancelled', status_reason: 'Cancelled via the API before it started' });
    expect((await call('GET', '/v2/instance-refreshes/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
  });

  it('cancels the refresh of a group being deleted', async () => {
    const k8s = await group('k8s-workers');
    const r = (await call('POST', `/v2/groups/${k8s.id}/instance-refreshes`, {})).json();
    await call('DELETE', `/v2/groups/${k8s.id}`);
    expect((await call('GET', `/v2/instance-refreshes/${r.id}`)).json()).toMatchObject({ status: 'Cancelled', status_reason: 'The group is being deleted' });
    expect((await call('POST', `/v2/groups/${k8s.id}/instance-refreshes`, {})).json().detail).toBe('The group is being deleted');
  });

  it('keeps the maximum instance lifetime within a day..a year; 0 or null removes it', async () => {
    const web = await group('web-frontend');
    expect(web.max_instance_lifetime).toBe(2592000);
    const short = await call('PATCH', `/v2/groups/${web.id}`, { max_instance_lifetime: 3600 });
    expect(short.json().detail[0].msg).toMatch(/max_instance_lifetime must be 0/);
    expect((await call('PATCH', `/v2/groups/${web.id}`, { max_instance_lifetime: 0 })).json().max_instance_lifetime).toBeNull();
    expect((await call('PATCH', `/v2/groups/${web.id}`, { max_instance_lifetime: 86400 })).json().max_instance_lifetime).toBe(86400);
    expect((await call('PATCH', `/v2/groups/${web.id}`, { max_instance_lifetime: null })).json().max_instance_lifetime).toBeNull();
  });

  it('answers inside the contract', async () => {
    const v = (await violations()) as { kind: string; token?: string }[];
    expect(v.filter((x) => x.token === tok)).toEqual([]);
  });
});

describe('managed objects', () => {
  let tok = '';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    mock.inject({
      method,
      url: `/autoscaling${url}`,
      headers: { 'x-auth-token': tok, ...(body ? { 'content-type': 'application/json' } : {}) },
      payload: body ? JSON.stringify(body) : undefined,
    });
  type Named = { id: string; name: string; operator?: { name: string; user_name: string } | null };
  const list = async (url: string) => (await call('GET', url)).json() as Named[];
  const named = async (url: string, name: string) => (await list(url)).find((x) => x.name === name)!;

  beforeAll(async () => {
    tok = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'managed' } })).json().token;
  });

  it('filters the lists by ?managed', async () => {
    const names = async (url: string) => (await list(url)).map((x) => x.name).sort();
    expect(await names('/v2/groups?managed=true')).toEqual(['alb-shop', 'ovks-prod-masters', 'ovks-prod-nodes']);
    expect(await names('/v2/groups?managed=false')).not.toContain('alb-shop');
    expect(await names('/v2/groups')).toHaveLength((await names('/v2/groups?managed=false')).length + 3);
    expect(await names('/v2/launch-templates?managed=true')).toEqual(['alb-shop', 'ovks-prod']);
    expect(await names('/v2/notification-targets?managed=true')).toEqual(['ovks-prod']);
    expect(await list('/v2/instances?managed=true')).toHaveLength(8);
  });

  it('refuses the changes of everybody but the user of the service', async () => {
    const nodes = await named('/v2/groups', 'ovks-prod-nodes');
    const refused = {
      detail: 'Group ovks-prod-nodes is managed by Kubernetes: only its user ovirt-k8s-service@internal-authz may change it',
      code: 'managed',
    };
    const vm = ((await call('GET', `/v2/groups/${nodes.id}/instances`)).json() as { instance_id: string }[])[0].instance_id;
    const hook = ((await call('GET', `/v2/groups/${nodes.id}/lifecycle-hooks`)).json() as { id: string }[])[0].id;
    for (const r of [
      await call('PATCH', `/v2/groups/${nodes.id}`, { max_size: 9 }),
      await call('DELETE', `/v2/groups/${nodes.id}`),
      await call('POST', `/v2/groups/${nodes.id}/set-desired-capacity`, { desired_capacity: 1 }),
      await call('DELETE', `/v2/lifecycle-hooks/${hook}`),
      await call('DELETE', `/v2/instances/${vm}`),
    ]) {
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual(refused);
    }
    const target = await named('/v2/notification-targets', 'ovks-prod');
    expect((await call('POST', `/v2/notification-targets/${target.id}/test`)).json().code).toBe('managed');
  });

  it('does not let other groups use a managed launch template', async () => {
    const batch = await named('/v2/groups', 'batch-workers');
    const lt = await named('/v2/launch-templates', 'ovks-prod');
    const r = await call('PATCH', `/v2/groups/${batch.id}`, { launch_template_id: lt.id });
    expect(r.statusCode).toBe(403);
    expect(r.json().detail).toContain('may use it');
  });

  it('a service takes its group and gives it back', async () => {
    const batch = await named('/v2/groups', 'batch-workers');
    const taken = await call('PATCH', `/v2/groups/${batch.id}`, { operator: { name: 'Batch' } });
    expect(taken.json().operator).toMatchObject({ name: 'Batch', url: null, user_name: 'admin@internal-authz' });
    // the same user, so it may
    const back = await call('PATCH', `/v2/groups/${batch.id}`, { operator: null });
    expect(back.statusCode).toBe(200);
    expect(back.json().operator).toBeNull();
  });

  it('answers inside the contract', async () => {
    const v = (await violations()) as { kind: string; token?: string }[];
    expect(v.filter((x) => x.token === tok)).toEqual([]);
  });
});

describe('load balancers of groups', () => {
  interface State {
    groupBalancers: { group: string; current: boolean; state: string; loadbalancer_id: string }[];
    provider: { loadbalancers: { id: string; name: string }[]; subnets: { id: string; name: string }[]; certificates: { id: string; name: string }[]; pools: { id: string; name: string }[] };
    lbAttachments: { id: string; autoscaling_group_id: string; pool_id: string; state: string; group_balancer_id?: string }[];
  }
  let h: Record<string, string>;
  let token: string;
  beforeAll(async () => {
    token = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'balancers' } })).json().token;
    h = { 'x-auth-token': token, 'content-type': 'application/json' };
  });
  const state = async () => (await mock.inject({ method: 'GET', url: `/__mock/sessions/${token}/state` })).json() as State;
  const call = (method: 'GET' | 'PATCH' | 'DELETE', url: string, body?: unknown) => mock.inject({ method, url: `/autoscaling${url}`, headers: h, payload: body ? JSON.stringify(body) : undefined });
  const named = async (name: string) => ((await call('GET', '/v2/groups')).json() as { id: string; name: string; load_balancer: Record<string, unknown> | null }[]).find((g) => g.name === name)!;
  const balancers = async (id: string) => (await call('GET', `/v2/groups/${id}/load-balancer`)).json() as { name: string; state: string; current: boolean; vip_address: string }[];

  it('has the ones of the seed', async () => {
    expect(await balancers((await named('shop')).id)).toMatchObject([{ name: 'asg-shop', state: 'Active', current: true, vip_address: '10.10.0.200' }]);
    expect(await balancers((await named('dns')).id)).toMatchObject([{ name: 'asg-dns', state: 'Error' }]);
    // two listeners on one port of the VMs share the pool
    const shop = (await named('shop')).id;
    expect((await state()).lbAttachments.filter((a) => a.autoscaling_group_id === shop)).toHaveLength(1);
  });

  it('checks the setting as the service does', async () => {
    const s = await state();
    const batch = await named('batch-workers');
    const subnet = s.provider.subnets.find((x) => x.name === 'frontend-v4')!.id;
    const put = (load_balancer: unknown, id = batch.id) => call('PATCH', `/v2/groups/${id}`, { load_balancer });
    const http = { protocol: 'HTTP', port: 80, target_port: 80 };
    const tcp = { protocol: 'TCP', port: 80, target_port: 80 };
    const certificate_id = s.provider.certificates.find((x) => x.name === 'prod-ingress')!.id;
    for (const [setting, text] of [
      [{ type: 'application', subnet_id: subnet, listeners: [tcp] }, 'application load balancers have HTTP and HTTPS'],
      [{ type: 'network', subnet_id: subnet, listeners: [tcp, tcp] }, 'every port may be given once'],
      [{ type: 'application', subnet_id: subnet, listeners: [{ ...http, protocol: 'HTTPS' }] }, 'HTTPS needs one'],
      [{ type: 'network', subnet_id: subnet, listeners: [tcp], health_check: { type: 'TCP', interval: 5, timeout: 6 } }, 'timeout must not be more than interval'],
      [{ type: 'network', subnet_id: batch.id, listeners: [tcp] }, `Subnet ${batch.id} does not exist`],
      [{ type: 'application', subnet_id: subnet, listeners: [{ ...http, protocol: 'HTTPS', certificate_id }] }, 'managed by Kubernetes'],
    ] as const) {
      const r = await put(setting);
      expect(r.statusCode).toBe(422);
      expect(JSON.stringify(r.json().detail)).toContain(text);
    }
    const shop = await named('shop');
    expect((await put({ ...shop.load_balancer, type: 'network', algorithm: null, health_check: null, listeners: [tcp] }, shop.id)).json().detail).toMatch(/^load_balancer: type cannot be changed/);
  });

  it('changes its pools with the setting only, and deletes it once they have drained', async () => {
    const shop = await named('shop');
    const [own] = (await state()).lbAttachments.filter((a) => a.autoscaling_group_id === shop.id);
    expect((await call('DELETE', `/v2/load-balancer-attachments/${own.id}`)).statusCode).toBe(409);
    const listeners = [{ protocol: 'HTTP', port: 80, target_port: 9090, certificate_id: null }];
    expect((await call('PATCH', `/v2/groups/${shop.id}`, { load_balancer: { ...shop.load_balancer, listeners } })).statusCode).toBe(200);
    const mine = (await state()).lbAttachments.filter((a) => a.autoscaling_group_id === shop.id);
    expect(mine.map((a) => a.state).sort()).toEqual(['Added', 'Removing']);
    expect((await call('PATCH', `/v2/groups/${shop.id}`, { load_balancer: null })).json().load_balancer).toBeNull();
    expect(await balancers(shop.id)).toMatchObject([{ state: 'Deleting', current: false }]);
  });

  it('answers inside the contract', async () => {
    const v = (await violations()) as { kind: string; token?: string }[];
    expect(v.filter((x) => x.token === token)).toEqual([]);
  });
});

describe('affinity of groups', () => {
  let tok = '';
  const call = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) =>
    mock.inject({
      method,
      url: `/autoscaling${url}`,
      headers: { 'x-auth-token': tok, ...(body ? { 'content-type': 'application/json' } : {}) },
      payload: body ? JSON.stringify(body) : undefined,
    });
  const group = async (name: string) => ((await call('GET', '/v2/groups')).json() as { id: string; name: string }[]).find((g) => g.name === name)!;
  const state = async () => (await mock.inject({ method: 'GET', url: `/__mock/sessions/${tok}/state` })).json();
  const engineGroup = async (name: string) => ((await state()).engineAffinityGroups as { id: string; name: string; rule?: string; enforcing?: boolean }[]).find((x) => x.name === name);
  const kept = async (gid: string) => (await call('GET', `/v2/groups/${gid}/affinity-groups`)).json() as { name: string; affinity_group_id: string; current: boolean; instances: number }[];
  const members = async (gid: string) =>
    ((await call('GET', `/v2/groups/${gid}/instances`)).json() as { affinity_group_ids?: string[] | null }[]).map((i) => i.affinity_group_ids ?? []);

  beforeAll(async () => {
    tok = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'affinity' } })).json().token;
  });

  it('a hard rule in a cluster of one host: the second VM waits for a host', async () => {
    const masters = await group('k8s-masters');
    const vms = (await call('GET', `/v2/groups/${masters.id}/instances`)).json() as { lifecycle_state: string; placement_reason?: string | null }[];
    expect(vms.map((i) => [i.lifecycle_state, !!i.placement_reason])).toEqual([
      ['InService', false],
      ['Pending', true],
    ]);
    expect(await kept(masters.id)).toEqual([expect.objectContaining({ name: 'asg-k8s-masters', current: true, instances: 2 })]);
    expect((await call('GET', '/v2/groups/00000000-0000-4000-8000-000000000000/affinity-groups')).statusCode).toBe(404);
  });

  it('checks the affinity as the service does', async () => {
    const batch = await group('batch-workers');
    const patch = (affinity: unknown) => call('PATCH', `/v2/groups/${batch.id}`, { affinity });
    const pack = (await engineGroup('batch-pack'))!.id;
    expect((await patch({})).json().detail[0].msg).toBe('Value error, affinity: either rule or affinity_group_ids');
    expect((await patch({ rule: 'spread', affinity_group_ids: [pack] })).json().detail[0].msg).toBe('Value error, affinity: either rule or affinity_group_ids');
    expect((await patch({ enforcing: true, affinity_group_ids: [pack] })).json().detail[0].msg).toBe(
      'Value error, affinity: enforcing goes with rule; an existing affinity group has its own',
    );
    expect((await patch({ affinity_group_ids: [pack, pack] })).json().detail[0].msg).toBe('Value error, affinity_group_ids: every affinity group may be given once');
    const other = (await engineGroup('k8s-spread'))!.id;
    const far = await patch({ affinity_group_ids: [other] });
    expect(far.statusCode).toBe(422);
    expect(far.json().detail).toMatch(new RegExp(`^The cluster [0-9a-f-]{36} the VMs are launched in has no affinity group ${other}$`));
    // the one of another group of the service
    const workers = await group('k8s-workers');
    expect((await call('PATCH', `/v2/groups/${workers.id}`, { affinity: { affinity_group_ids: [(await engineGroup('asg-k8s-masters'))!.id] } })).json().detail).toContain(
      'asg-k8s-masters is the one the service keeps',
    );
    expect(await kept(batch.id)).toEqual([]);
  });

  it('makes the affinity group of a rule, renames it with the group and removes it', async () => {
    const batch = await group('batch-workers');
    const patch = (body: unknown) => call('PATCH', `/v2/groups/${batch.id}`, body);
    const soft = await patch({ affinity: { rule: 'spread' } });
    expect(soft.json()).toMatchObject({ affinity: { rule: 'spread', enforcing: false, affinity_group_ids: [] }, warnings: [] });
    // three hosts for a max_size of 20
    const hard = await patch({ affinity: { rule: 'spread', enforcing: true } });
    expect(hard.json().warnings).toEqual([
      'Affinity group asg-batch-workers runs every VM on a host of its own, and the cluster has 3 host(s) for a max_size of 20: the VMs beyond 3 wait until a host is free',
    ]);
    expect((await patch({ max_size: 21 })).json().warnings).toHaveLength(1);
    expect((await call('GET', `/v2/groups/${batch.id}`)).json().warnings ?? []).toEqual([]);
    const [own] = await kept(batch.id);
    expect(own).toMatchObject({ name: 'asg-batch-workers', instances: 4 });
    expect(await engineGroup('asg-batch-workers')).toMatchObject({ rule: 'spread', enforcing: true });

    await patch({ name: 'batch' });
    expect(await kept(batch.id)).toEqual([expect.objectContaining({ name: 'asg-batch', affinity_group_id: own.affinity_group_id })]);
    await patch({ affinity: { affinity_group_ids: [(await engineGroup('batch-pack'))!.id] } });
    expect(await kept(batch.id)).toEqual([]);
    expect(await engineGroup('asg-batch')).toBeUndefined();
    expect((await members(batch.id)).flat()).toEqual(Array(4).fill((await engineGroup('batch-pack'))!.id));
    expect((await patch({ affinity: null })).json().affinity).toBeNull();
    expect((await members(batch.id)).flat()).toEqual([]);
  });

  it('keeps an affinity group for a rule only', async () => {
    const workers = await group('k8s-workers');
    const masters = await group('k8s-masters');
    await call('PATCH', `/v2/groups/${masters.id}`, { affinity: null });
    await call('PATCH', `/v2/groups/${workers.id}`, { affinity: { rule: 'together' } });
    expect((await kept(workers.id)).map((x) => x.name)).toEqual(['asg-k8s-workers']);
    expect((await state()).groupAffinityGroups).toHaveLength(1);
  });

  it('answers inside the contract', async () => {
    const v = (await violations()) as { kind: string; token?: string }[];
    expect(v.filter((x) => x.token === tok)).toEqual([]);
  });
});

describe('group networks', () => {
  let tok = '';
  const call = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) =>
    mock.inject({
      method,
      url: `/autoscaling${url}`,
      headers: { 'x-auth-token': tok, ...(body ? { 'content-type': 'application/json' } : {}) },
      payload: body ? JSON.stringify(body) : undefined,
    });
  const group = async (name: string) => ((await call('GET', '/v2/groups')).json() as { id: string; name: string }[]).find((g) => g.name === name)!;
  const state = async () => (await mock.inject({ method: 'GET', url: `/__mock/sessions/${tok}/state` })).json();
  const ids = async () => {
    const st = await state();
    const net = (name: string) => (st.engineNetworks as { id: string; name: string }[]).find((x) => x.name === name)!.id;
    const sg = (name: string) => (st.provider.security_groups as { id: string; name: string }[]).find((x) => x.name === name)!.id;
    return { net, sg };
  };
  const profiles = async (gid: string) => (await call('GET', `/v2/groups/${gid}/vnic-profiles`)).json() as { name: string; nic: string; current: boolean; instances: number; security_group_ids: string[] | null }[];

  beforeAll(async () => {
    tok = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'default' } })).json().token;
  });

  it('lists the profiles of a group: the current one, then those of a former network still used', async () => {
    const web = await group('web-frontend');
    const { sg } = await ids();
    expect(await profiles(web.id)).toEqual([
      // two VMs of version 2 and the one the instance refresh launched
      expect.objectContaining({ name: 'asg-web-frontend-nic1', current: true, instances: 3, security_group_ids: [sg('web-http'), sg('ssh-admin')] }),
      expect.objectContaining({ name: 'asg-web-frontend-nic1', current: false, instances: 1, security_group_ids: [sg('web-http')] }),
    ]);
    expect((await call('GET', '/v2/groups/00000000-0000-4000-8000-000000000000/vnic-profiles')).statusCode).toBe(404);
  });

  it('checks the networks and security groups as the service does', async () => {
    const batch = await group('batch-workers');
    const { net, sg } = await ids();
    const patch = (nics: unknown) => call('PATCH', `/v2/groups/${batch.id}`, { network_interfaces: nics });
    expect((await patch([{ nic: 'nic1', network_id: net('ovirtmgmt'), security_group_ids: [sg('web-http')] }])).json().detail).toBe(
      'nic1: security groups need an external network of ovirt-provider-ovn, ovirtmgmt is not',
    );
    // the service names the cluster by its id
    const clusters = (await mock.inject({ method: 'GET', url: '/engine/ovirt-engine/api/clusters', headers: { authorization: `Bearer ${tok}` } })).json().cluster as { id: string; name: string }[];
    const production = clusters.find((c) => c.name === 'Production')!.id;
    expect((await patch([{ nic: 'nic1', network_id: net('staging-net') }])).json().detail).toBe(
      `nic1: network staging-net is not attached to the cluster ${production} the VMs are launched in`,
    );
    expect((await patch([{ nic: 'nic1', network_id: net('prod-backend'), security_group_ids: ['00000000-0000-4000-8000-000000000000'] }])).json().detail).toBe(
      'Security group 00000000-0000-4000-8000-000000000000 does not exist at ovirt-provider-ovn',
    );
    const twice = await patch([
      { nic: 'nic1', network_id: net('prod-backend') },
      { nic: 'nic1', network_id: net('prod-frontend') },
    ]);
    expect(twice.json().detail[0].msg).toBe('Value error, network_interfaces: every NIC may be given once');
    expect(await profiles(batch.id)).toEqual([]);
  });

  it('makes a profile per NIC; a new network makes a new one, an unused former one goes', async () => {
    const batch = await group('batch-workers');
    const { net, sg } = await ids();
    const ok = await call('PATCH', `/v2/groups/${batch.id}`, { network_interfaces: [{ nic: 'nic2', network_id: net('prod-backend'), security_group_ids: [sg('db-clients')] }] });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().network_interfaces).toEqual([{ nic: 'nic2', network_id: net('prod-backend'), security_group_ids: [sg('db-clients')] }]);
    expect(await profiles(batch.id)).toEqual([expect.objectContaining({ name: 'asg-batch-workers-nic2', current: true, instances: 0 })]);
    expect((await state()).engineVnicProfiles.some((x: { name: string }) => x.name === 'asg-batch-workers-nic2')).toBe(true);
    await call('PATCH', `/v2/groups/${batch.id}`, { network_interfaces: [{ nic: 'nic2', network_id: net('prod-frontend') }] });
    expect(await profiles(batch.id)).toEqual([expect.objectContaining({ name: 'asg-batch-workers-nic2', current: true, security_group_ids: null })]);
    expect((await state()).engineVnicProfiles.filter((x: { name: string }) => x.name === 'asg-batch-workers-nic2')).toHaveLength(1);
    // [] puts the VMs back on the profiles of the launch template
    expect((await call('PATCH', `/v2/groups/${batch.id}`, { network_interfaces: [] })).json().network_interfaces).toEqual([]);
    expect(await profiles(batch.id)).toEqual([]);
  });

  it('answers inside the contract', async () => {
    const v = (await violations()) as { kind: string; token?: string }[];
    expect(v.filter((x) => x.token === tok)).toEqual([]);
  });
});
