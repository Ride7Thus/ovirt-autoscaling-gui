// Typed client of the ovirt-autoscaling API v2, as served through the BFF:
//   <base>/api/autoscaling/v2/... -> the backend (127.0.0.1:8098 on the engine host)
import createClient, { type Middleware } from 'openapi-fetch';
import type { AsgPaths } from './types';
import { ApiError } from './errors';

export interface ApiOptions {
  /** Base URL of the BFF, e.g. "./" (relative, works behind any proxy prefix). */
  baseUrl: string;
  getToken: () => string | null;
  /** Called on 401/403 so the app can refresh the SSO token. */
  onUnauthorized?: (status: number) => void;
  fetch?: typeof fetch;
}

function join(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path}`;
}

export function createApi(opts: ApiOptions) {
  const auth: Middleware = {
    onRequest({ request }) {
      const token = opts.getToken();
      if (token) request.headers.set('X-Auth-Token', token);
      return request;
    },
    async onResponse({ response, schemaPath }) {
      if (response.ok) return response;
      if (response.status === 401 || response.status === 403) opts.onUnauthorized?.(response.status);
      let body: unknown;
      const text = await response.clone().text();
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      throw ApiError.fromBody(response.status, body, schemaPath);
    },
  };
  const asg = createClient<AsgPaths>({ baseUrl: join(opts.baseUrl, 'api/autoscaling'), fetch: opts.fetch });
  asg.use(auth);
  return { asg };
}

export type Api = ReturnType<typeof createApi>;
