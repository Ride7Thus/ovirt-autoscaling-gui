import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildMock } from '../../mock-backend/src/server';
import { buildApp, describeError } from '../src/app';
import { loadConfig } from '../src/config';

let mock: FastifyInstance;
let bff: FastifyInstance;
const auth = { 'x-auth-token': 'tok' };

beforeAll(async () => {
  mock = buildMock({ staticToken: 'tok' });
  const addr = await mock.listen({ port: 0, host: '127.0.0.1' });
  bff = buildApp(loadConfig({ AUTOSCALING_URL: `${addr}/autoscaling`, ENGINE_URL: `${addr}/engine/ovirt-engine`, LOG_LEVEL: 'silent' }));
});
afterAll(async () => {
  await bff.close();
  await mock.close();
});

describe('bff', () => {
  it('proxies the API with the token', async () => {
    const r = await bff.inject({ method: 'GET', url: '/api/autoscaling/v2/groups', headers: auth });
    expect(r.statusCode).toBe(200);
    expect(r.json().map((g: { name: string }) => g.name)).toContain('web-frontend');
  });
  it('passes errors of the backend through', async () => {
    const r = await bff.inject({ method: 'GET', url: '/api/autoscaling/v2/groups' });
    expect(r.statusCode).toBe(401);
    expect(r.json().detail).toBeTruthy();
  });
  it('proxies bodies and query strings', async () => {
    const created = await bff.inject({
      method: 'POST',
      url: '/api/autoscaling/v2/cluster-profiles',
      headers: { ...auth, 'content-type': 'application/json' },
      payload: JSON.stringify({ cpu_max: 4, ram_max: 8 }),
    });
    expect(created.statusCode).toBe(201);
    const groups = (await bff.inject({ method: 'GET', url: '/api/autoscaling/v2/groups', headers: auth })).json() as { id: string; name: string }[];
    const web = groups.find((g) => g.name === 'web-frontend')!;
    const r = await bff.inject({ method: 'GET', url: `/api/autoscaling/v2/instances?autoscaling_group_id=${web.id}`, headers: auth });
    // three in service and one under the termination notice
    expect(r.json()).toHaveLength(4);
  });
  it('maps engine VMs with cluster and host names', async () => {
    const r = await bff.inject({ method: 'GET', url: '/api/engine/vms', headers: auth });
    expect(r.statusCode).toBe(200);
    const vms = r.json().vms as { name: string; cluster?: string; host?: string }[];
    expect(vms.find((v) => v.name === 'db-01')).toMatchObject({ status: 'up', cluster: 'Production', host: 'host-01' });
  });
  it('maps engine templates without Blank', async () => {
    const r = await bff.inject({ method: 'GET', url: '/api/engine/templates', headers: auth });
    const templates = r.json().templates as { name: string; version?: string; cpus?: number; memoryMiB?: number; cluster?: string }[];
    expect(templates.some((t) => t.name === 'Blank')).toBe(false);
    expect(templates.find((t) => t.name === 'web-template')).toMatchObject({ cluster: 'Production', cpus: 2, memoryMiB: 4096 });
    expect(templates.find((t) => t.version === 'kernel-6.12')).toMatchObject({ name: 'k8s-node' });
  });
  it('serves the catalog of engine objects for launch templates', async () => {
    const r = await bff.inject({ method: 'GET', url: '/api/engine/catalog', headers: auth });
    expect(r.statusCode).toBe(200);
    const c = r.json();
    expect(c.unavailable).toEqual([]);
    expect(c.clusters.map((x: { name: string }) => x.name)).toEqual(['Production', 'Staging']);
    const staging = c.clusters[1].id;
    expect(c.hosts.find((x: { name: string }) => x.name === 'host-04')).toMatchObject({ cluster: 'Staging', clusterId: staging });
    expect(c.instanceTypes.find((x: { name: string }) => x.name === 'XLarge')).toMatchObject({ cpus: 4, memoryMiB: 16384 });
    expect(c.vnicProfiles.find((x: { name: string }) => x.name === 'frontend')).toMatchObject({ network: 'prod-frontend' });
    expect(c.affinityGroups.find((x: { name: string }) => x.name === 'k8s-spread')).toMatchObject({ cluster: 'Staging' });
    expect(c.affinityLabels.map((x: { name: string }) => x.name)).toEqual(['gpu', 'rack-a', 'ssd']);
    const templates = (await bff.inject({ method: 'GET', url: '/api/engine/templates', headers: auth })).json().templates;
    expect(templates.find((x: { name: string }) => x.name === 'win2022-iis')).toMatchObject({ os: 'windows_2022' });
  });
  it('names the catalog lists the engine refused', async () => {
    const token = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'default' } })).json().token;
    await mock.inject({ method: 'POST', url: `/__mock/sessions/${token}/faults`, payload: { op: 'engine:listInstanceTypes', status: 403 } });
    const r = await bff.inject({ method: 'GET', url: '/api/engine/catalog', headers: { 'x-auth-token': token } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ unavailable: ['instanceTypes'], instanceTypes: [] });
    expect(r.json().clusters).toHaveLength(2);
  });
  it('needs a token for the engine', async () => {
    const r = await bff.inject({ method: 'GET', url: '/api/engine/vms' });
    expect(r.statusCode).toBe(401);
  });
  it('reports capabilities', async () => {
    const r = await bff.inject({ method: 'GET', url: '/api/capabilities' });
    expect(r.json()).toMatchObject({ engine: true, build: { commit: 'dev', date: '' } });
  });
  it('answers 502 when the backend is down', async () => {
    const down = buildApp(loadConfig({ AUTOSCALING_URL: 'http://127.0.0.1:1', LOG_LEVEL: 'silent' }));
    const r = await down.inject({ method: 'GET', url: '/api/autoscaling/v2/groups', headers: auth });
    await down.close();
    expect(r.statusCode).toBe(502);
    expect(r.json().detail).toMatch(/http:\/\/127\.0\.0\.1:1: .*ECONNREFUSED/);
  });
  it('answers 503 for the engine when it is not configured', async () => {
    const none = buildApp(loadConfig({ LOG_LEVEL: 'silent' }));
    const r = await none.inject({ method: 'GET', url: '/api/engine/templates', headers: auth });
    await none.close();
    expect(r.statusCode).toBe(503);
  });
  it('describes nested causes', () => {
    const e = new TypeError('fetch failed', { cause: Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }) });
    expect(describeError(e)).toBe('fetch failed: UNABLE_TO_VERIFY_LEAF_SIGNATURE unable to verify the first certificate');
  });
});
