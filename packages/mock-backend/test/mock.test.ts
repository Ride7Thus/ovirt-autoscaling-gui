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
    expect((await get('/v2/info', { 'x-auth-token': good.json().token })).json()).toMatchObject({ metrics_source: 'prometheus', controller: { leader: true } });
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
  it('terminates an instance, lowering desired capacity down to min_size', async () => {
    const k8s = await groupId('k8s-workers');
    const instances = (await get(`/v2/groups/${k8s}/instances`)).json() as { instance_id: string; status: string }[];
    const serving = instances.filter((i) => i.status === 'up');
    const r = await send('DELETE', `/v2/instances/${serving[0].instance_id}?drain=true&decrement_desired_capacity=true`);
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ status: 'terminating', termination_requested: 'drain' });
    expect((await get(`/v2/groups/${k8s}`)).json().desired_capacity).toBe(1);
    expect((await send('DELETE', `/v2/instances/${serving[1].instance_id}?decrement_desired_capacity=true`)).statusCode).toBe(409);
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
    // the request outside the contract above is recorded; every answer fits it
    const v = (await violations()) as { kind: string }[];
    expect(v.filter((x) => x.kind === 'response')).toEqual([]);
    expect(v.filter((x) => x.kind === 'request')).toHaveLength(1);
  });
});
