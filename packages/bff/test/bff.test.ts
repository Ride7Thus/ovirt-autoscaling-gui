import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildMock } from '../../mock-backend/src/server';
import { buildApp, describeError } from '../src/app';
import { loadConfig } from '../src/config';

let mock: FastifyInstance;
let bff: FastifyInstance;
let keystone: string;
const auth = { 'x-auth-token': 'tok' };

beforeAll(async () => {
  mock = buildMock({ staticToken: 'tok' });
  const addr = await mock.listen({ port: 0, host: '127.0.0.1' });
  keystone = `${addr}/provider/keystone/v2.0`;
  bff = buildApp(loadConfig({ AUTOSCALING_URL: `${addr}/autoscaling`, ENGINE_URL: `${addr}/engine/ovirt-engine`, PROVIDER_KEYSTONE_URL: keystone, LOG_LEVEL: 'silent' }));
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
    expect(c.vnicProfiles.find((x: { name: string }) => x.name === 'frontend')).toMatchObject({ network: 'prod-frontend', dataCenter: 'Default' });
    // networks of ovirt-provider-ovn are external (security groups apply on them)
    expect(c.networks.find((x: { name: string }) => x.name === 'prod-frontend')).toMatchObject({ external: true, dataCenter: 'Default' });
    expect(c.networks.filter((x: { name: string }) => x.name === 'ovirtmgmt')).toEqual([
      expect.objectContaining({ external: false, dataCenter: 'Default' }),
      expect.objectContaining({ external: false, dataCenter: 'Edge' }),
    ]);
    // with the rule between their VMs, and whether the service keeps them for a group
    expect(c.affinityGroups.find((x: { name: string }) => x.name === 'k8s-spread')).toMatchObject({ cluster: 'Staging', rule: 'spread', enforcing: false, managed: false });
    expect(c.affinityGroups.find((x: { name: string }) => x.name === 'web-spread')).toMatchObject({ cluster: 'Production', rule: 'spread', enforcing: true });
    expect(c.affinityGroups.find((x: { name: string }) => x.name === 'batch-pack')).toMatchObject({ rule: 'together', enforcing: false });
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
  it('serves the load balancers of the provider from its Keystone catalog', async () => {
    const r = await bff.inject({ method: 'GET', url: '/api/provider/catalog', headers: auth });
    expect(r.statusCode).toBe(200);
    const c = r.json();
    expect(c.unavailable).toEqual([]);
    expect(c.loadBalancers.map((x: { name: string }) => x.name)).toEqual(['api-lb', 'web-lb']);
    const api = c.loadBalancers[0];
    expect(api).toMatchObject({ vipAddress: '10.20.0.10', operatingStatus: 'DEGRADED' });
    expect(c.listeners.find((x: { name: string }) => x.name === 'api-http')).toMatchObject({ loadBalancerId: api.id, protocol: 'TCP', port: 8080 });
    // one member of another VM and the two of the group orders-api
    const pool = c.pools.find((x: { name: string }) => x.name === 'api-pool');
    expect(pool).toMatchObject({ loadBalancerId: api.id, algorithm: 'SOURCE_IP_PORT', members: 3 });
    expect(pool.healthMonitorId).toBeTruthy();
    expect(pool.listenerIds).toEqual([c.listeners.find((x: { name: string }) => x.name === 'api-http').id]);
    expect(c.subnets.find((x: { id: string }) => x.id === api.vipSubnetId)).toMatchObject({ name: 'backend-v4', cidr: '10.20.0.0/24', network: 'prod-backend' });
    expect(c.securityGroups.map((x: { name: string }) => x.name)).toEqual(['db-clients', 'Default', 'ssh-admin', 'web-http']);
    expect(c.securityGroups.find((x: { name: string }) => x.name === 'web-http')).toMatchObject({ description: 'HTTP and HTTPS from anywhere' });
  });
  it('gives the certificates when application load balancers can be made', async () => {
    const plain = (await bff.inject({ method: 'GET', url: '/api/provider/catalog', headers: auth })).json();
    expect(plain).toMatchObject({ applicationLoadBalancers: false, certificates: [] });
    const session = async () => (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'balancers' } })).json().token as string;
    const c = (await bff.inject({ method: 'GET', url: '/api/provider/catalog', headers: { 'x-auth-token': await session() } })).json();
    expect(c).toMatchObject({ applicationLoadBalancers: true, unavailable: [] });
    expect(c.certificates.map((x: { name: string; operator?: string }) => [x.name, x.operator])).toEqual([['prod-ingress', 'Kubernetes'], ['shop-tls', undefined], ['wildcard', undefined]]);
    expect(c.loadBalancers.find((x: { name: string }) => x.name === 'asg-shop')).toMatchObject({ provider: 'envoy', operator: 'Autoscaling' });
    const answering = async (status: number) => {
      const token = await session();
      await mock.inject({ method: 'POST', url: `/__mock/sessions/${token}/faults`, payload: { op: 'provider:listCertificates', status } });
      return (await bff.inject({ method: 'GET', url: '/api/provider/catalog', headers: { 'x-auth-token': token } })).json();
    };
    expect(await answering(500)).toMatchObject({ applicationLoadBalancers: true, httpsListeners: true, certificates: [], unavailable: ['certificates'] });
    // a version of ovirt-loadbalancing-provider without certificates
    expect(await answering(404)).toMatchObject({ applicationLoadBalancers: true, httpsListeners: false, certificates: [], unavailable: [] });
  });
  it('passes the refusal of the provider Keystone on', async () => {
    const r = await bff.inject({ method: 'GET', url: '/api/provider/catalog', headers: { 'x-auth-token': 'not-a-session' } });
    expect(r.statusCode).toBe(403);
    expect(r.json().detail).toMatch(/^The ovirt-provider-ovn answered 403 for .*\/provider\/keystone\/v2\.0\/tokens$/);
  });
  it('names the provider lists it could not read', async () => {
    const token = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'default' } })).json().token;
    await mock.inject({ method: 'POST', url: `/__mock/sessions/${token}/faults`, payload: { op: 'provider:listSubnets', status: 500 } });
    const r = await bff.inject({ method: 'GET', url: '/api/provider/catalog', headers: { 'x-auth-token': token } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ unavailable: ['subnets'], subnets: [] });
    expect(r.json().pools).toHaveLength(4);
    // a session of its own: the BFF keeps the catalog of a token for a while
    const other2 = (await mock.inject({ method: 'POST', url: '/__mock/sessions', payload: { scenario: 'default' } })).json().token;
    await mock.inject({ method: 'POST', url: `/__mock/sessions/${other2}/faults`, payload: { op: 'provider:listSecurityGroups', status: 500 } });
    const noGroups = await bff.inject({ method: 'GET', url: '/api/provider/catalog', headers: { 'x-auth-token': other2 } });
    expect(noGroups.json()).toMatchObject({ unavailable: ['securityGroups'], securityGroups: [] });
    expect(noGroups.json().subnets).not.toHaveLength(0);
    // the pools are needed (another BFF: this one keeps the catalog of the token)
    await mock.inject({ method: 'POST', url: `/__mock/sessions/${token}/faults`, payload: { op: 'provider:listPools', status: 500 } });
    const other = buildApp(loadConfig({ PROVIDER_KEYSTONE_URL: keystone, LOG_LEVEL: 'silent' }));
    const failed = await other.inject({ method: 'GET', url: '/api/provider/catalog', headers: { 'x-auth-token': token } });
    await other.close();
    expect(failed.statusCode).toBe(502);
    expect(failed.json().detail).toMatch(/answered 500 for .*\/lbaas\/pools$/);
  });
  it('takes the provider Keystone on the engine host by default', () => {
    expect(loadConfig({ ENGINE_URL: 'https://engine.example.com/ovirt-engine' }).providerKeystoneUrl).toBe('https://engine.example.com:35357/v2.0');
    expect(loadConfig({ ENGINE_URL: 'https://engine.example.com/ovirt-engine', PROVIDER_KEYSTONE_URL: '' }).providerKeystoneUrl).toBe('');
    expect(loadConfig({}).providerKeystoneUrl).toBe('');
  });
  it('answers 503 for the provider when it is not configured', async () => {
    const none = buildApp(loadConfig({ ENGINE_URL: 'https://engine.example.com/ovirt-engine', PROVIDER_KEYSTONE_URL: '', LOG_LEVEL: 'silent' }));
    const r = await none.inject({ method: 'GET', url: '/api/provider/catalog', headers: auth });
    const caps = await none.inject({ method: 'GET', url: '/api/capabilities' });
    await none.close();
    expect(r.statusCode).toBe(503);
    expect(caps.json()).toMatchObject({ engine: true, provider: false });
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
