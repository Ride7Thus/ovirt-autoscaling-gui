// BFF: serves the SPA and proxies the ovirt-autoscaling API and parts of the
// engine API. The browser only talks to this server (same origin as the
// engine through Apache). The SSO token passes through: X-Auth-Token to the
// autoscaling API, which validates it; Authorization: Bearer to the engine;
// to ovirt-provider-ovn, which takes it at its Keystone. The BFF neither
// validates nor stores it.
//
//   /api/autoscaling/*      -> AUTOSCALING_URL/* (the API v2 under /v2, /healthz)
//   /api/engine/vms         -> names, status, cluster and host of the VMs
//   /api/engine/templates   -> templates (not Blank) with cluster, vCPUs, memory and OS type
//   /api/engine/catalog     -> what a launch template version may name: clusters, hosts,
//                              instance types, networks, vNIC profiles, CPU profiles, affinity groups / labels
//   /api/provider/catalog   -> load balancers, listeners, pools, subnets and security groups of ovirt-provider-ovn,
//                              certificates of ovirt-loadbalancing-provider when it is the one behind the Keystone
//                              (read only: the autoscaling service registers the members)
//   /api/capabilities, /healthz
//
// The engine lists are read without ?follow (the engine answers 500 for the
// whole list when following one link fails); clusters and hosts are joined
// by id and optional: a failure leaves their names out. The provider lists
// are read at the endpoints of its Keystone v2.0 catalog (token auth with the
// user's token). Every list is kept per token for ENGINE_CACHE_SECONDS.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { Agent, request } from 'undici';
import type { ProviderCatalog, ProviderCertificate, ProviderSecurityGroup, ProviderSubnet } from '@asg-ui/shared';
import type { Config } from './config';

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'content-length', 'content-encoding']);
const BLANK_TEMPLATE_ID = '00000000-0000-0000-0000-000000000000';

interface VmView {
  id: string;
  name: string;
  status: string;
  cluster?: string;
  host?: string;
}

interface TemplateView {
  id: string;
  name: string;
  version?: string;
  cluster?: string;
  cpus?: number;
  memoryMiB?: number;
  os?: string;
}

interface CatalogItem {
  id: string;
  name: string;
  cluster?: string;
  clusterId?: string;
  network?: string;
  cpus?: number;
  memoryMiB?: number;
  rule?: 'spread' | 'together';
  enforcing?: boolean;
  managed?: boolean;
}

type EngineList = Record<string, any[] | undefined>;

/**
 * The rule between the VMs of an affinity group (none when it only has one for hosts), and
 * whether ovirt-autoscaling keeps it for a group (it says so in the description). The JSON of
 * the engine has booleans as strings.
 */
function affinityRule(x: { description?: string; vms_rule?: Record<'enabled' | 'positive' | 'enforcing', string | boolean | undefined> }): Partial<CatalogItem> {
  const is = (v: string | boolean | undefined) => String(v) === 'true';
  const managed = !!x.description?.startsWith('managed by ovirt-autoscaling, group ');
  if (!is(x.vms_rule?.enabled)) return { managed };
  return { managed, rule: is(x.vms_rule?.positive) ? 'together' : 'spread', enforcing: is(x.vms_rule?.enforcing) };
}

/** vCPUs and MiB of a template or an instance type (the engine sends numbers as strings). */
function size(x: { cpu?: { topology?: { sockets?: string; cores?: string; threads?: string } }; memory?: string }) {
  const topo = x.cpu?.topology;
  const cpus = topo ? Number(topo.sockets ?? 1) * Number(topo.cores ?? 1) * Number(topo.threads ?? 1) : undefined;
  return {
    cpus: cpus !== undefined && Number.isFinite(cpus) ? cpus : undefined,
    memoryMiB: x.memory ? Math.round(Number(x.memory) / 1024 / 1024) : undefined,
  };
}

export function buildApp(cfg: Config): FastifyInstance {
  const app = Fastify({ logger: { level: cfg.logLevel }, bodyLimit: 1024 * 1024 });
  const ca = cfg.caFile && existsSync(cfg.caFile) ? readFileSync(cfg.caFile) : undefined;
  const dispatcher = new Agent({
    connect: { ca, rejectUnauthorized: !cfg.tlsInsecure },
    headersTimeout: cfg.timeoutMs,
    bodyTimeout: cfg.timeoutMs,
  });

  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  const fail = (reply: FastifyReply, status: number, detail: string) => reply.code(status).send({ detail });

  async function proxy(req: FastifyRequest, reply: FastifyReply) {
    const rest = (req.params as { '*'?: string })['*'] ?? '';
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const url = `${cfg.autoscalingUrl}/${rest}${qs}`;
    const headers: Record<string, string> = { accept: 'application/json' };
    for (const h of ['x-auth-token', 'authorization']) {
      const v = req.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
    const body = req.body as Buffer | undefined;
    if (body && body.length) headers['content-type'] = String(req.headers['content-type'] ?? 'application/json');
    try {
      const res = await request(url, { method: req.method as 'GET', headers, body: body && body.length ? body : undefined, dispatcher });
      reply.code(res.statusCode);
      for (const [k, v] of Object.entries(res.headers)) {
        if (!HOP_BY_HOP.has(k.toLowerCase()) && v !== undefined) reply.header(k, v);
      }
      const buf = Buffer.from(await res.body.arrayBuffer());
      return reply.send(buf.length ? buf : undefined);
    } catch (e) {
      req.log.warn({ err: e, url }, 'autoscaling request failed');
      return fail(reply, 502, `The autoscaling service is not reachable at ${cfg.autoscalingUrl}: ${describeError(e)}`);
    }
  }
  app.all('/api/autoscaling/*', proxy);
  app.all('/api/autoscaling', proxy);

  /** GET of an engine collection with the user's token. */
  async function engineGet(token: string, name: string): Promise<EngineList> {
    const res = await request(`${cfg.engineUrl}/api/${name}`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}`, version: '4' },
      dispatcher,
    });
    const text = await res.body.text();
    if (res.statusCode >= 400) throw new UpstreamError(ENGINE.name, res.statusCode, `${cfg.engineUrl}/api/${name}`, text);
    return JSON.parse(text || '{}') as EngineList;
  }

  /** A request to ovirt-provider-ovn: X-Auth-Token unless it is the Keystone token request. */
  async function providerSend(url: string, token: string | null, body?: unknown): Promise<Record<string, any>> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (token) headers['x-auth-token'] = token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await request(url, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), dispatcher });
    const text = await res.body.text();
    if (res.statusCode >= 400) throw new UpstreamError(PROVIDER.name, res.statusCode, url, text);
    return JSON.parse(text || '{}') as Record<string, any>;
  }

  /** id -> name of an engine collection; empty when it cannot be read. */
  async function namesOf(req: FastifyRequest, token: string, name: string, key: string): Promise<Map<string, string>> {
    try {
      return new Map(((await engineGet(token, name))[key] ?? []).map((x) => [x.id as string, x.name as string]));
    } catch (e) {
      req.log.warn({ err: e }, `engine ${name} not available`);
      return new Map();
    }
  }

  /** A GET of the BFF answered from the engine or the provider, kept per token for ENGINE_CACHE_SECONDS. */
  function tokenRoute<T extends object>(path: string, upstream: Upstream, load: (req: FastifyRequest, token: string) => Promise<T>) {
    const cache = new Map<string, { at: number; body: T }>();
    app.get(path, async (req, reply) => {
      const base = upstream.url(cfg);
      if (!base) return fail(reply, 503, upstream.off);
      const token = req.headers['x-auth-token'];
      if (typeof token !== 'string' || !token) return fail(reply, 401, 'An SSO token of the engine is required');
      const ckey = createHash('sha256').update(token).digest('hex');
      const hit = cache.get(ckey);
      if (hit && Date.now() - hit.at < cfg.engineCacheSeconds * 1000) return hit.body;
      try {
        const body = await load(req, token);
        cache.set(ckey, { at: Date.now(), body });
        if (cache.size > 100) cache.delete(cache.keys().next().value as string);
        return body;
      } catch (e) {
        if (e instanceof UpstreamError) {
          req.log.warn({ status: e.status, url: e.url, body: e.body.slice(0, 500) }, `${e.who} answered an error`);
          // the Keystone of the provider refuses a token it does not accept with 403
          const code = e.status === 401 ? 401 : e.status === 403 && e.who === PROVIDER.name ? 403 : 502;
          return fail(reply, code, `The ${e.who} answered ${e.status} for ${e.url}`);
        }
        if (e instanceof Refusal) return fail(reply, 502, e.message);
        req.log.warn({ err: e }, `${upstream.name} request failed`);
        return fail(reply, 502, `The ${upstream.name} is not reachable at ${base}: ${describeError(e)}`);
      }
    });
  }
  const engineRoute = <T extends object>(path: string, load: (req: FastifyRequest, token: string) => Promise<T>) => tokenRoute(path, ENGINE, load);

  engineRoute('/api/engine/vms', async (req, token) => {
    const [json, clusters, hosts] = await Promise.all([engineGet(token, 'vms'), namesOf(req, token, 'clusters', 'cluster'), namesOf(req, token, 'hosts', 'host')]);
    const vms: VmView[] = (json.vm ?? []).map((v) => ({
      id: v.id,
      name: v.name,
      status: v.status,
      cluster: v.cluster?.name ?? clusters.get(v.cluster?.id),
      host: v.host?.name ?? hosts.get(v.host?.id),
    }));
    return { vms };
  });

  engineRoute('/api/engine/templates', async (req, token) => {
    const [json, clusters] = await Promise.all([engineGet(token, 'templates'), namesOf(req, token, 'clusters', 'cluster')]);
    const templates: TemplateView[] = (json.template ?? [])
      .filter((t) => t.id !== BLANK_TEMPLATE_ID)
      .map((t) => {
        const number = t.version?.version_number;
        return {
          id: t.id,
          name: t.name,
          version: t.version?.version_name ?? (number && number !== '1' ? String(number) : undefined),
          cluster: t.cluster?.name ?? clusters.get(t.cluster?.id),
          ...size(t),
          os: t.os?.type,
        };
      });
    return { templates };
  });

  // What a launch template version may name. Clusters are needed (affinity groups are read per
  // cluster); every other list is optional: when the engine refuses it, it is empty and named in
  // `unavailable`, and the dialog takes an ID there.
  engineRoute('/api/engine/catalog', async (req, token) => {
    const clusterList = (await engineGet(token, 'clusters')).cluster ?? [];
    const clusterNames = new Map(clusterList.map((c) => [c.id as string, c.name as string]));
    const unavailable: string[] = [];
    const optional = async (what: string, load: () => Promise<CatalogItem[]>) => {
      try {
        return await load();
      } catch (e) {
        req.log.warn({ err: e }, `engine ${what} not available`);
        unavailable.push(what);
        return [];
      }
    };
    const inCluster = (x: any): CatalogItem => ({ id: x.id, name: x.name, clusterId: x.cluster?.id, cluster: clusterNames.get(x.cluster?.id) });
    const [hosts, instanceTypes, networks, vnicProfiles, cpuProfiles, affinityGroups, affinityLabels] = await Promise.all([
      optional('hosts', async () => ((await engineGet(token, 'hosts')).host ?? []).map(inCluster)),
      optional('instanceTypes', async () => ((await engineGet(token, 'instancetypes')).instance_type ?? []).map((x) => ({ id: x.id, name: x.name, ...size(x) }))),
      optional('networks', async () => {
        const [networks, dataCenters] = await Promise.all([engineGet(token, 'networks'), namesOf(req, token, 'datacenters', 'data_center')]);
        return (networks.network ?? []).map((x) => ({ id: x.id, name: x.name, external: !!x.external_provider, dataCenter: dataCenters.get(x.data_center?.id) }));
      }),
      optional('vnicProfiles', async () => {
        const [profiles, networks, dataCenters] = await Promise.all([
          engineGet(token, 'vnicprofiles'),
          engineGet(token, 'networks').catch((e): EngineList => {
            req.log.warn({ err: e }, 'engine networks not available');
            return {};
          }),
          namesOf(req, token, 'datacenters', 'data_center'),
        ]);
        const byId = new Map((networks.network ?? []).map((n) => [n.id as string, n]));
        return (profiles.vnic_profile ?? []).map((x) => {
          const n = byId.get(x.network?.id);
          return { id: x.id, name: x.name, network: n?.name, dataCenter: dataCenters.get(n?.data_center?.id) };
        });
      }),
      optional('cpuProfiles', async () => ((await engineGet(token, 'cpuprofiles')).cpu_profile ?? []).map(inCluster)),
      optional('affinityGroups', async () => {
        const perCluster = await Promise.all(
          clusterList.map(async (c) =>
            ((await engineGet(token, `clusters/${c.id}/affinitygroups`)).affinity_group ?? []).map((x) => ({ ...inCluster({ ...x, cluster: { id: c.id } }), ...affinityRule(x) })),
          ),
        );
        return perCluster.flat();
      }),
      optional('affinityLabels', async () => ((await engineGet(token, 'affinitylabels')).affinity_label ?? []).map((x) => ({ id: x.id, name: x.name }))),
    ]);
    const byName = (a: CatalogItem, b: CatalogItem) => a.name.localeCompare(b.name);
    return {
      clusters: clusterList.map((c) => ({ id: c.id as string, name: c.name as string })).sort(byName),
      hosts: hosts.sort(byName),
      instanceTypes: instanceTypes.sort(byName),
      networks: networks.sort(byName),
      vnicProfiles: vnicProfiles.sort(byName),
      cpuProfiles: cpuProfiles.sort(byName),
      affinityGroups: affinityGroups.sort(byName),
      affinityLabels: affinityLabels.sort(byName),
      unavailable,
    };
  });

  // Load balancers, listeners and pools are needed; subnets are optional (the attachment then
  // takes the VIP subnet of the load balancer, the dialog an ID).
  tokenRoute('/api/provider/catalog', PROVIDER, async (req, token) => {
    const access = (await providerSend(`${cfg.providerKeystoneUrl}/tokens`, null, { auth: { token: { id: token } } })).access ?? {};
    const ptoken: string = access.token?.id ?? token;
    const endpoints = new Map<string, string>();
    for (const s of access.serviceCatalog ?? []) {
      const url = (s.endpoints ?? []).map((x: { publicURL?: string }) => x.publicURL).find(Boolean);
      if (url && s.type) endpoints.set(s.type, url);
    }
    const lbUrl = endpoints.get('load-balancer');
    if (!lbUrl) throw new Refusal('The catalog of ovirt-provider-ovn has no load-balancer endpoint: is its [PROVIDER] octavia-port 0?');
    const lbaas = `${versioned(lbUrl, 'v2')}/lbaas`;
    const [lbs, listeners, pools] = await Promise.all(['loadbalancers', 'listeners', 'pools'].map((k) => providerSend(`${lbaas}/${k}`, ptoken)));
    const unavailable: string[] = [];
    let subnets: ProviderSubnet[] = [];
    try {
      const net = endpoints.get('network');
      if (!net) throw new Error('no network endpoint in the catalog');
      const [s, n] = await Promise.all([providerSend(`${versioned(net, 'v2.0')}/subnets`, ptoken), providerSend(`${versioned(net, 'v2.0')}/networks`, ptoken)]);
      const networks = new Map<string, string>((n.networks ?? []).map((x: any) => [x.id, x.name]));
      subnets = (s.subnets ?? []).map((x: any) => ({ id: x.id, name: x.name ?? '', cidr: x.cidr ?? undefined, networkId: x.network_id ?? undefined, network: networks.get(x.network_id) }));
    } catch (e) {
      req.log.warn({ err: e }, 'provider subnets not available');
      unavailable.push('subnets');
    }
    let securityGroups: ProviderSecurityGroup[] = [];
    try {
      const net = endpoints.get('network');
      if (!net) throw new Error('no network endpoint in the catalog');
      const g = await providerSend(`${versioned(net, 'v2.0')}/security-groups`, ptoken);
      securityGroups = (g.security_groups ?? []).map((x: any) => ({ id: x.id, name: x.name ?? '', description: x.description || undefined }));
    } catch (e) {
      req.log.warn({ err: e }, 'provider security groups not available');
      unavailable.push('securityGroups');
    }
    // What load balancers can be made for a group: application ones (envoy) and their
    // certificates are of ovirt-loadbalancing-provider, whose Keystone may be the one here.
    let applicationLoadBalancers = false;
    let httpsListeners = false;
    let certificates: ProviderCertificate[] = [];
    try {
      const providers = await providerSend(`${lbaas}/providers`, ptoken);
      applicationLoadBalancers = (providers.providers ?? []).some((x: { name?: string }) => x.name === 'envoy');
      if (applicationLoadBalancers) {
        httpsListeners = true;
        const base = versioned(lbUrl, 'v2').replace(/\/v2$/, '');
        const list = (await providerSend(`${base}/v1/certificates`, ptoken)) as unknown as any[];
        certificates = list.map((x) => ({ id: x.id, name: x.name ?? '', hostnames: x.hostnames ?? [], notAfter: x.not_after ?? undefined, operator: x.operator?.name ?? undefined }));
      }
    } catch (e) {
      // its first versions have application load balancers without certificates and HTTPS
      if (applicationLoadBalancers && e instanceof UpstreamError && e.status === 404) httpsListeners = false;
      else {
        req.log.warn({ err: e }, 'provider certificates not available');
        unavailable.push('certificates');
      }
    }
    const first = (xs: { id?: string }[] | undefined) => xs?.find((x) => x.id)?.id;
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    return {
      loadBalancers: (lbs.loadbalancers ?? [])
        .map((x: any) => ({
          id: x.id,
          name: x.name ?? '',
          vipAddress: x.vip_address ?? undefined,
          vipSubnetId: x.vip_subnet_id ?? undefined,
          provisioningStatus: x.provisioning_status ?? undefined,
          operatingStatus: x.operating_status ?? undefined,
          provider: x.provider ?? undefined,
          operator: x.operator?.name ?? undefined,
        }))
        .sort(byName),
      listeners: (listeners.listeners ?? [])
        .map((x: any) => ({
          id: x.id,
          name: x.name ?? '',
          loadBalancerId: first(x.loadbalancers),
          protocol: x.protocol ?? undefined,
          port: x.protocol_port ?? undefined,
          defaultPoolId: x.default_pool_id ?? undefined,
        }))
        .sort(byName),
      pools: (pools.pools ?? [])
        .map((x: any) => ({
          id: x.id,
          name: x.name ?? '',
          loadBalancerId: first(x.loadbalancers),
          listenerIds: (x.listeners ?? []).map((l: { id: string }) => l.id),
          protocol: x.protocol ?? undefined,
          algorithm: x.lb_algorithm ?? undefined,
          healthMonitorId: x.healthmonitor_id ?? undefined,
          members: (x.members ?? []).length,
        }))
        .sort(byName),
      subnets: subnets.sort(byName),
      securityGroups: securityGroups.sort(byName),
      applicationLoadBalancers,
      httpsListeners,
      certificates: certificates.sort(byName),
      unavailable,
    } satisfies ProviderCatalog;
  });

  app.get('/api/capabilities', async () => ({ version: cfg.version, build: cfg.build, engine: !!cfg.engineUrl, provider: !!cfg.providerKeystoneUrl }));
  app.get('/healthz', async () => ({ ok: true, version: cfg.version, build: cfg.build }));

  if (cfg.staticDir && existsSync(cfg.staticDir)) {
    app.register(fastifyStatic, { root: cfg.staticDir, index: ['index.html'], cacheControl: true, maxAge: '1h' });
    app.addHook('onSend', async (req, reply, payload) => {
      if (req.url === '/' || req.url.startsWith('/?') || req.url.startsWith('/index.html')) reply.header('cache-control', 'no-cache');
      return payload;
    });
  }
  return app;
}

/** "fetch failed" says nothing: undici keeps the reason (TLS, DNS, refused) in `cause`. */
export function describeError(e: unknown): string {
  const parts: string[] = [];
  for (let cur: unknown = e; cur && parts.length < 3; cur = (cur as { cause?: unknown }).cause) {
    const { code, message } = cur as { code?: string; message?: string };
    const text = [code, message].filter(Boolean).join(' ');
    if (text && !parts.includes(text)) parts.push(text);
  }
  return parts.join(': ') || String(e);
}

/** Where a token route reads: its base URL and the answer when it is not configured. */
interface Upstream {
  name: string;
  url: (cfg: Config) => string;
  off: string;
}

const ENGINE: Upstream = { name: 'engine', url: (c) => c.engineUrl, off: 'The engine API is not configured' };
const PROVIDER: Upstream = { name: 'ovirt-provider-ovn', url: (c) => c.providerKeystoneUrl, off: 'The Keystone of ovirt-provider-ovn is not configured' };

/** An endpoint of a Keystone catalog with its API version: the provider gives them without. */
function versioned(base: string, version: string): string {
  const b = base.replace(/\/+$/, '');
  return b.endsWith(`/${version}`) ? b : `${b}/${version}`;
}

class UpstreamError extends Error {
  constructor(
    readonly who: string,
    readonly status: number,
    readonly url: string,
    readonly body: string,
  ) {
    super(`${who} answered ${status} for ${url}`);
  }
}

/** The upstream answered, but not what is needed: 502 with this message. */
class Refusal extends Error {}
