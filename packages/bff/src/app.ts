// BFF: serves the SPA and proxies the ovirt-autoscaling API and parts of the
// engine API. The browser only talks to this server (same origin as the
// engine through Apache). The SSO token passes through: X-Auth-Token to the
// autoscaling API, which validates it; Authorization: Bearer to the engine.
// The BFF neither validates nor stores it.
//
//   /api/autoscaling/*      -> AUTOSCALING_URL/* (the API v2 under /v2, /healthz)
//   /api/engine/vms         -> names, status, cluster and host of the VMs
//   /api/engine/templates   -> templates (not Blank) with cluster, vCPUs and memory
//   /api/capabilities, /healthz
//
// The engine lists are read without ?follow (the engine answers 500 for the
// whole list when following one link fails); clusters and hosts are joined
// by id and optional: a failure leaves their names out. Both lists are kept
// per token for ENGINE_CACHE_SECONDS.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { Agent, request } from 'undici';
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
}

type EngineList = Record<string, any[] | undefined>;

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
    if (res.statusCode >= 400) throw new EngineError(res.statusCode, `${cfg.engineUrl}/api/${name}`, text);
    return JSON.parse(text || '{}') as EngineList;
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

  function engineRoute<T>(path: string, load: (req: FastifyRequest, token: string) => Promise<T[]>, key: string) {
    const cache = new Map<string, { at: number; items: T[] }>();
    app.get(path, async (req, reply) => {
      if (!cfg.engineUrl) return fail(reply, 503, 'The engine API is not configured');
      const token = req.headers['x-auth-token'];
      if (typeof token !== 'string' || !token) return fail(reply, 401, 'An SSO token of the engine is required');
      const ckey = createHash('sha256').update(token).digest('hex');
      const hit = cache.get(ckey);
      if (hit && Date.now() - hit.at < cfg.engineCacheSeconds * 1000) return { [key]: hit.items };
      try {
        const items = await load(req, token);
        cache.set(ckey, { at: Date.now(), items });
        if (cache.size > 100) cache.delete(cache.keys().next().value as string);
        return { [key]: items };
      } catch (e) {
        if (e instanceof EngineError) {
          req.log.warn({ status: e.status, url: e.url, body: e.body.slice(0, 500) }, 'engine answered an error');
          const code = e.status === 401 ? 401 : 502;
          return fail(reply, code, `The engine answered ${e.status} for ${e.url}`);
        }
        req.log.warn({ err: e }, 'engine request failed');
        return fail(reply, 502, `The engine is not reachable at ${cfg.engineUrl}: ${describeError(e)}`);
      }
    });
  }

  engineRoute<VmView>(
    '/api/engine/vms',
    async (req, token) => {
      const [json, clusters, hosts] = await Promise.all([engineGet(token, 'vms'), namesOf(req, token, 'clusters', 'cluster'), namesOf(req, token, 'hosts', 'host')]);
      return (json.vm ?? []).map((v) => ({
        id: v.id,
        name: v.name,
        status: v.status,
        cluster: v.cluster?.name ?? clusters.get(v.cluster?.id),
        host: v.host?.name ?? hosts.get(v.host?.id),
      }));
    },
    'vms',
  );

  engineRoute<TemplateView>(
    '/api/engine/templates',
    async (req, token) => {
      const [json, clusters] = await Promise.all([engineGet(token, 'templates'), namesOf(req, token, 'clusters', 'cluster')]);
      return (json.template ?? [])
        .filter((t) => t.id !== BLANK_TEMPLATE_ID)
        .map((t) => {
          const topo = t.cpu?.topology;
          const cpus = topo ? Number(topo.sockets ?? 1) * Number(topo.cores ?? 1) * Number(topo.threads ?? 1) : undefined;
          const number = t.version?.version_number;
          return {
            id: t.id,
            name: t.name,
            version: t.version?.version_name ?? (number && number !== '1' ? String(number) : undefined),
            cluster: t.cluster?.name ?? clusters.get(t.cluster?.id),
            cpus: Number.isFinite(cpus) ? cpus : undefined,
            memoryMiB: t.memory ? Math.round(Number(t.memory) / 1024 / 1024) : undefined,
          };
        });
    },
    'templates',
  );

  app.get('/api/capabilities', async () => ({ version: cfg.version, build: cfg.build, engine: !!cfg.engineUrl }));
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

class EngineError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
  ) {
    super(`engine answered ${status} for ${url}`);
  }
}
