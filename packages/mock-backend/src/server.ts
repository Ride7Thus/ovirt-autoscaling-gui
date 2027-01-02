// Mock ovirt-autoscaling on one port:
//   /autoscaling/...                       API v2 (real backend: 127.0.0.1:8098)
//   /engine/ovirt-engine/api/...           fake engine REST API (engine.ts)
//   /provider/keystone/v2.0/tokens         fake ovirt-provider-ovn: Keystone v2.0 with its catalog,
//   /provider/octavia/v2/lbaas/...         the Octavia lists and the networking lists the BFF
//   /provider/neutron/v2.0/...             reads (balancing.ts, Session.provider)
//   /__mock/...                            test control: sessions, faults, call log
// Every request and response of the API is validated against
// contracts/autoscaling-v2.yaml; any violation is recorded and served by
// GET /__mock/calls. Errors have the FastAPI shape {"detail": ...}.
//
// The fake engine rejects ?follow: the real one answers 500 for the whole
// list when following one link fails, so the BFF must not use it.
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { asgHandlers } from './autoscaling';
import { keystoneTokens } from './balancing';
import { API, Contracts } from './contracts';
import {
  engineAffinityGroups,
  engineAffinityLabels,
  engineClusters,
  engineCpuProfiles,
  engineHosts,
  engineInstanceTypes,
  engineDataCenters,
  engineNetworks,
  engineTemplates,
  engineVms,
  engineVnicProfiles,
} from './engine';
import { authorize, operatorOf } from './managed';
import { SCENARIOS, seed } from './seed';
import { HttpError, Session } from './state';

export interface MockOptions {
  /** Token of a pre-created "default" session for dev (e.g. "dev"). */
  staticToken?: string;
  logger?: boolean;
}

export interface Violation {
  op: string;
  token?: string;
  kind: 'request' | 'response';
  status?: number;
  errors: string[];
}

class BadJson extends Error {}

function tokenOf(req: FastifyRequest): string | undefined {
  const header = req.headers['x-auth-token'];
  if (typeof header === 'string' && header) return header;
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ''));
  return m ? m[1] : undefined;
}

export function buildMock(opts: MockOptions = {}): FastifyInstance {
  const contracts = new Contracts();
  const sessions = new Map<string, Session>();
  const calls = new Map<string, number>();
  const violations: Violation[] = [];
  let tokenCounter = 0;

  const newSession = (scenario: string, token?: string) => {
    const t = token ?? `mock-token-${String(++tokenCounter).padStart(4, '0')}-${Math.random().toString(36).slice(2, 10)}`;
    const s = new Session(t, scenario);
    seed(s, scenario);
    sessions.set(t, s);
    return s;
  };
  if (opts.staticToken) newSession('default', opts.staticToken);

  const handlers = asgHandlers({
    login: (u, p) => (u && p && p !== 'wrong' ? newSession('default').token : null),
  });

  const app = Fastify({ logger: opts.logger ?? false });
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = String(body);
    if (!text) return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      done(new BadJson('JSON decode error') as Error, undefined);
    }
  });

  const count = (key: string) => calls.set(key, (calls.get(key) ?? 0) + 1);

  app.all('/autoscaling/*', async (req: FastifyRequest, reply: FastifyReply) => {
    const path = '/' + ((req.params as { '*': string })['*'] ?? '');
    const query = Object.fromEntries(Object.entries((req.query as Record<string, string | string[]>) ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
    const m = contracts.match(req.method, path);
    if (!m) {
      if (contracts.pathExists(path)) return reply.code(405).send({ detail: 'Method Not Allowed' });
      return reply.code(404).send({ detail: 'Not Found' });
    }
    const { op, params } = m;
    const key = `${API}:${op.operationId}`;
    count(key);
    const token = tokenOf(req);
    let session = token ? sessions.get(token) : undefined;

    const respond = (status: number, body: unknown) => {
      const errors = contracts.validateResponse(op, status, body);
      if (errors.length) violations.push({ op: key, token, kind: 'response', status, errors });
      reply.code(status);
      if (typeof body === 'string') return reply.type('text/plain; version=0.0.4').send(body);
      return body === undefined ? reply.send() : reply.send(body);
    };

    if (op.secured) {
      if (!token) return respond(401, { detail: 'An SSO token of the engine is required' });
      if (!session) return respond(401, { detail: 'The engine does not accept the token' });
    }
    // /healthz, /metrics and /v2/tokens without a session: a default one, not kept
    session ??= new Session('anonymous', 'default');

    const reqErrors = op.requestSchema ? contracts.validateRequest(op, req.body ?? null) : [];
    if (reqErrors.length) {
      violations.push({ op: key, token, kind: 'request', errors: reqErrors });
      return respond(422, { detail: reqErrors.map((e) => ({ loc: ['body'], msg: `Contract violation: ${e}`, type: 'value_error' })) });
    }

    const fault = session.takeFault(key);
    if (fault) return respond(fault.status, { detail: fault.message });
    try {
      const h = handlers[op.operationId];
      if (!h) throw new HttpError(500, `${op.operationId} is not implemented by the mock`);
      const body = { ...((req.body as Record<string, any> | null) ?? {}) };
      authorize(session, req.method, op.operationId, params, body);
      if ('operator' in body) body.operator = operatorOf(body.operator);
      const res = h(session, { params, query, body });
      return respond(res.status, res.body);
    } catch (e) {
      if (e instanceof HttpError) {
        const detail = (e as HttpError & { detail?: unknown }).detail ?? e.message;
        return respond(e.status, { detail, ...(e.code ? { code: e.code } : {}) });
      }
      app.log.error(e);
      return respond(500, { detail: String(e) });
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof BadJson) return reply.code(422).send({ detail: [{ loc: ['body', 0], msg: 'JSON decode error', type: 'json_invalid' }] });
    return reply.code(500).send({ detail: err instanceof Error ? err.message : String(err) });
  });

  const engine = (path: string, op: string, body: (s: Session, params: Record<string, string>) => unknown) =>
    app.get(`/engine/ovirt-engine/api/${path}`, async (req, reply) => {
      const auth = String(req.headers.authorization ?? '');
      const s = sessions.get(auth.replace(/^Bearer\s+/i, ''));
      if (!s) return reply.code(401).send({ detail: 'Unauthorized' });
      if ((req.query as { follow?: string }).follow) return reply.code(400).send({ detail: 'follow is not expected' });
      count(`engine:${op}`);
      const fault = s.takeFault(`engine:${op}`);
      if (fault) return reply.code(fault.status).send({ fault: { reason: fault.message } });
      const out = body(s, req.params as Record<string, string>);
      if (out === null) return reply.code(404).send({ fault: { reason: 'Not Found' } });
      return out;
    });
  engine('vms', 'listVms', engineVms);
  engine('templates', 'listTemplates', engineTemplates);
  engine('clusters', 'listClusters', engineClusters);
  engine('hosts', 'listHosts', engineHosts);
  engine('instancetypes', 'listInstanceTypes', engineInstanceTypes);
  engine('networks', 'listNetworks', engineNetworks);
  engine('datacenters', 'listDataCenters', engineDataCenters);
  engine('vnicprofiles', 'listVnicProfiles', engineVnicProfiles);
  engine('cpuprofiles', 'listCpuProfiles', engineCpuProfiles);
  engine('affinitylabels', 'listAffinityLabels', engineAffinityLabels);
  engine('clusters/:cluster_id/affinitygroups', 'listAffinityGroups', (s, p) => engineAffinityGroups(s, p.cluster_id));

  // ovirt-provider-ovn: Keystone v2.0 takes the engine SSO token (token auth) and answers a
  // catalog that points back here; Octavia and the networking API take it as X-Auth-Token.
  app.post('/provider/keystone/v2.0/tokens', async (req, reply) => {
    const id = (req.body as { auth?: { token?: { id?: string } } } | undefined)?.auth?.token?.id;
    const s = id ? sessions.get(id) : undefined;
    count('provider:createToken');
    if (!s) return reply.code(403).send({ error: { code: 403, title: 'Forbidden', message: 'The token is not valid' } });
    const fault = s.takeFault('provider:createToken');
    if (fault) return reply.code(fault.status).send({ error: { code: fault.status, message: fault.message } });
    return keystoneTokens(`${req.protocol}://${req.headers.host}`, id!);
  });
  const provider = (path: string, op: string, body: (s: Session) => unknown) =>
    app.get(`/provider/${path}`, async (req, reply) => {
      const s = sessions.get(String(req.headers['x-auth-token'] ?? ''));
      if (!s) return reply.code(401).send({ error: { code: 401, message: 'Unauthorized' } });
      count(`provider:${op}`);
      const fault = s.takeFault(`provider:${op}`);
      if (fault) return reply.code(fault.status).send({ error: { code: fault.status, message: fault.message } });
      return body(s);
    });
  provider('octavia/v2/lbaas/loadbalancers', 'listLoadBalancers', (s) => ({ loadbalancers: s.provider.loadbalancers }));
  provider('octavia/v2/lbaas/listeners', 'listListeners', (s) => ({ listeners: s.provider.listeners }));
  provider('octavia/v2/lbaas/pools', 'listPools', (s) => ({ pools: s.provider.pools }));
  provider('octavia/v2/lbaas/providers', 'listProviders', (s) => ({ providers: s.provider.providers }));
  provider('octavia/v1/certificates', 'listCertificates', (s) => s.provider.certificates);
  provider('neutron/v2.0/subnets', 'listSubnets', (s) => ({ subnets: s.provider.subnets }));
  provider('neutron/v2.0/networks', 'listNetworks', (s) => ({ networks: s.provider.networks }));
  provider('neutron/v2.0/security-groups', 'listSecurityGroups', (s) => ({ security_groups: s.provider.security_groups }));

  app.post('/__mock/sessions', async (req) => {
    const scenario = ((req.body as { scenario?: string }) ?? {}).scenario ?? 'default';
    if (!(SCENARIOS as readonly string[]).includes(scenario)) throw new Error(`unknown scenario ${scenario}`);
    return { token: newSession(scenario).token };
  });
  app.post('/__mock/sessions/:token/faults', async (req, reply) => {
    const s = sessions.get((req.params as { token: string }).token);
    if (!s) return reply.code(404).send({ error: 'no session' });
    const b = req.body as { op: string; status?: number; message?: string; times?: number };
    s.faults.push({ op: b.op, status: b.status ?? 500, message: b.message ?? 'Injected failure', times: b.times ?? 1 });
    return { ok: true };
  });
  app.get('/__mock/sessions/:token/state', async (req, reply) => {
    const s = sessions.get((req.params as { token: string }).token);
    if (!s) return reply.code(404).send({ error: 'no session' });
    const dump = (m: Map<string, unknown>) => [...m.values()];
    return {
      groups: dump(s.groups),
      policies: dump(s.policies),
      profiles: dump(s.profiles),
      instances: dump(s.instances),
      vms: dump(s.vms),
      launchTemplates: dump(s.launchTemplates),
      launchVersions: [...s.launchVersions.values()].flatMap((m) => [...m.values()]),
      hooks: dump(s.hooks),
      actions: s.actions.map(({ token: _t, ...a }) => a),
      targets: [...s.targets.values()].map((t) => ({ ...t, secret: s.secrets.get(t.id) ?? null })),
      groupNotifications: dump(s.groupNotifications),
      activities: s.activities,
      sent: s.sent,
      lbAttachments: dump(s.lbAttachments),
      lbMembers: s.lbMembers,
      provider: s.provider,
      groupBalancers: s.groupBalancers,
      instanceRefreshes: dump(s.instanceRefreshes),
      engineNetworks: dump(s.engine.networks),
      engineVnicProfiles: dump(s.engine.vnicProfiles),
      groupProfiles: s.groupProfiles,
      engineAffinityGroups: dump(s.engine.affinityGroups),
      groupAffinityGroups: s.groupAffinityGroups,
    };
  });
  app.get('/__mock/calls', async () => ({
    calls: Object.fromEntries([...calls.entries()].sort()),
    violations,
    operations: contracts.operationIds(),
  }));
  app.delete('/__mock/calls', async () => {
    calls.clear();
    violations.length = 0;
    return { ok: true };
  });
  app.get('/__mock/healthz', async () => ({ ok: true }));

  return app;
}
