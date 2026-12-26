// Loads contracts/autoscaling-v2.yaml (the OpenAPI 3.1 contract of
// ovirt-autoscaling) and validates requests and responses against it with Ajv
// (JSON Schema 2020-12, which is what OpenAPI 3.1 schemas are). Ajv and
// ajv-formats are CommonJS: their default export may come wrapped in `default`.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020Import, { type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsImport from 'ajv-formats';
import { parse } from 'yaml';

const Ajv2020 = (Ajv2020Import as unknown as { default?: typeof Ajv2020Import }).default ?? Ajv2020Import;
const addFormats = (addFormatsImport as unknown as { default?: typeof addFormatsImport }).default ?? addFormatsImport;

export const SPEC_FILE = 'autoscaling-v2.yaml';
export const API = 'asg';

export interface Operation {
  method: string;
  path: string;
  operationId: string;
  regex: RegExp;
  paramNames: string[];
  requestSchema?: string;
  /** status ("200", "404") -> schema ref; '' for a body that is not JSON (text/plain); null for no body */
  responses: Record<string, string | null>;
  secured: boolean;
}

const here = dirname(fileURLToPath(import.meta.url));

export function contractsDir(): string {
  return process.env.CONTRACTS_DIR ?? resolve(here, '../../../contracts');
}

function escapePointer(s: string): string {
  return s.replace(/~/g, '~0').replace(/\//g, '~1');
}

const METHODS = ['get', 'post', 'put', 'delete', 'patch'];

type Json = Record<string, any>;

export class Contracts {
  readonly doc: Json;
  readonly operations: Operation[];
  private readonly ajv: InstanceType<typeof Ajv2020>;
  private readonly cache = new Map<string, ValidateFunction>();

  constructor(dir = contractsDir()) {
    this.doc = parse(readFileSync(resolve(dir, SPEC_FILE), 'utf8')) as Json;
    this.ajv = new Ajv2020({ strict: false, allErrors: true, validateSchema: false });
    addFormats(this.ajv);
    this.ajv.addSchema(this.doc, API);
    this.operations = this.collect(this.doc);
  }

  private collect(doc: Json): Operation[] {
    const out: Operation[] = [];
    const globalSecured = Array.isArray(doc.security) && doc.security.length > 0;
    for (const [path, item] of Object.entries<Json>(doc.paths ?? {})) {
      for (const method of METHODS) {
        const op = item[method] as Json | undefined;
        if (!op) continue;
        const ptr = `#/paths/${escapePointer(path)}/${method}`;
        const paramNames: string[] = [];
        const pattern = path.replace(/\{([^}]+)\}/g, (_m, name: string) => {
          paramNames.push(name);
          return '([^/]+)';
        });
        const regex = new RegExp(`^${pattern.replace(/\/$/, '')}/?$`);
        let requestSchema: string | undefined;
        if (op.requestBody?.content?.['application/json']?.schema) {
          requestSchema = `${API}${ptr}/requestBody/content/application~1json/schema`;
        }
        const responses: Record<string, string | null> = {};
        for (const [status, r] of Object.entries<Json>(op.responses ?? {})) {
          if (r?.content?.['application/json']?.schema) responses[status] = `${API}${ptr}/responses/${status}/content/application~1json/schema`;
          else responses[status] = r?.content ? '' : null;
        }
        const secured = op.security ? op.security.length > 0 : globalSecured;
        out.push({ method: method.toUpperCase(), path, operationId: op.operationId, regex, paramNames, requestSchema, responses, secured });
      }
    }
    return out;
  }

  match(method: string, path: string): { op: Operation; params: Record<string, string> } | null {
    for (const op of this.operations) {
      if (op.method !== method) continue;
      const m = op.regex.exec(path);
      if (!m) continue;
      const params: Record<string, string> = {};
      op.paramNames.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1])));
      return { op, params };
    }
    return null;
  }

  /** True when some operation serves this path with another method (-> 405). */
  pathExists(path: string): boolean {
    return this.operations.some((op) => op.regex.test(path));
  }

  private validator(ref: string): ValidateFunction {
    let v = this.cache.get(ref);
    if (!v) {
      v = this.ajv.compile({ $ref: ref });
      this.cache.set(ref, v);
    }
    return v;
  }

  validateRequest(op: Operation, body: unknown): string[] {
    if (!op.requestSchema) return [];
    return this.run(this.validator(op.requestSchema), body);
  }

  validateResponse(op: Operation, status: number, body: unknown): string[] {
    const ref = op.responses[String(status)];
    if (ref === undefined) return [`status ${status} is not documented for ${op.operationId}`];
    if (ref === '') return [];
    if (ref === null) return body === undefined || body === null || body === '' ? [] : [`${op.operationId} ${status} must have no body`];
    return this.run(this.validator(ref), body);
  }

  private run(v: ValidateFunction, data: unknown): string[] {
    if (v(data)) return [];
    return (v.errors ?? []).map((e: ErrorObject) => `${e.instancePath || '/'} ${e.message}${e.params ? ' ' + JSON.stringify(e.params) : ''}`);
  }

  operationIds(): { api: string; operationId: string; method: string; path: string }[] {
    return this.operations.map(({ operationId, method, path }) => ({ api: API, operationId, method, path }));
  }
}
