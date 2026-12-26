// In-memory state of one mock session (one token = one isolated backend + engine).
import type { ClusterProfile, Group, Instance, Policy } from '@asg-ui/shared';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface EngineVmRec {
  id: string;
  name: string;
  status: 'up' | 'down' | 'powering_up' | 'image_locked' | 'paused';
  cluster: string;
  host?: string;
}

export interface EngineTemplateRec {
  id: string;
  name: string;
  /** null: the base version */
  versionName: string | null;
  versionNumber: number;
  cluster: string;
  cpus: number;
  memoryMiB: number;
}

export interface Fault {
  /** "asg:<operationId>", e.g. "asg:list_groups", or "engine:listVms" */
  op: string;
  status: number;
  message: string;
  times: number;
}

/** Deterministic PRNG (mulberry32) so ids are stable between runs. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Session {
  readonly token: string;
  readonly scenario: string;
  groups = new Map<string, Group>();
  policies = new Map<string, Policy>();
  profiles = new Map<string, ClusterProfile>();
  /** keyed by instance_id (the oVirt VM id) */
  instances = new Map<string, Instance>();
  vms = new Map<string, EngineVmRec>();
  templates = new Map<string, EngineTemplateRec>();
  /** groups in their scaling cooldown: set-desired-capacity with honor_cooldown answers 409 */
  cooldown = new Set<string>();
  metricsSource: 'prometheus' | 'dwh' = 'prometheus';
  controller = { healthy: true, leader: true };
  faults: Fault[] = [];
  private rnd: () => number;
  private clock: number;

  constructor(token: string, scenario: string, seed = 20261225) {
    this.token = token;
    this.scenario = scenario;
    this.rnd = prng(seed);
    this.clock = Date.parse('2026-12-20T09:00:00Z');
  }

  /** Minutes a cpu / ram policy has to cover at least (DWH samples about once a minute). */
  get minEvaluationPeriod(): number {
    return this.metricsSource === 'dwh' ? 2 : 1;
  }

  uuid(): string {
    const hex = Array.from({ length: 32 }, () => Math.floor(this.rnd() * 16).toString(16));
    hex[12] = '4';
    hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
    const h = hex.join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  /** Advances the fake clock by `minutes` and returns an ISO timestamp with a Z suffix. */
  now(minutes = 1): string {
    this.clock += minutes * 60_000;
    return new Date(this.clock).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  takeFault(op: string): Fault | undefined {
    const i = this.faults.findIndex((f) => f.op === op || f.op === '*');
    if (i < 0) return undefined;
    const f = this.faults[i];
    if (--f.times <= 0) this.faults.splice(i, 1);
    return f;
  }
}

export function notFound(what: string): HttpError {
  return new HttpError(404, `${what} not found`);
}
