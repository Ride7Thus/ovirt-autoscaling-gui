// Authentication.
//  - Embedded (iframe in WebAdmin, ?embedded=1): asks the AutoscalingPlugin UI
//    plugin for the SSO token of the WebAdmin session via postMessage.
//  - Standalone: logs in through the autoscaling API (POST /v2/tokens, an SSO
//    token of the engine) and keeps the token in sessionStorage.
//
// The plugin code runs in its own hidden iframe of WebAdmin, so its reply
// comes from a sibling frame: messages from same-origin frames of our parent
// are accepted. The request carries no secret. On 401/403 the token is asked
// for again: WebAdmin may have renewed it. The current token lives in module
// state (one AuthProvider per page), so that the API client middleware reads
// it outside of React rendering.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createApi, type Api } from '@asg-ui/shared';

const STORAGE_KEY = 'asg-ui.token';
const HANDSHAKE_TIMEOUT_MS = 8000;
const PREFIX = 'autoscaling-ui';

export type AuthState = { status: 'waiting' } | { status: 'ready'; token: string } | { status: 'login' } | { status: 'error'; reason: 'no-token' };

interface AuthCtx {
  state: AuthState;
  embedded: boolean;
  api: Api;
  login(username: string, password: string): Promise<void>;
  logout(): void;
  retry(): void;
  /** Asks WebAdmin for a fresh token (embedded) after a 401/403. */
  refreshToken(): void;
  /** Locale reported by WebAdmin (e.g. "ru_RU"), if any. */
  engineLocale: string | null;
}

const Ctx = createContext<AuthCtx | null>(null);

const tokenStore: { current: string | null } = { current: null };

/** Asks the plugin to open a place of WebAdmin, and a page in the UI behind it. */
export function openInWebAdmin(to: { place: string; ui?: { path: string; hash: string } }) {
  window.parent.postMessage({ type: `${PREFIX}:open`, place: to.place, path: to.ui?.path, hash: to.ui?.hash }, window.location.origin);
}

export function isEmbedded(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (params.get('embedded') === '1') return true;
  try {
    return window.parent !== window;
  } catch {
    return true;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const embedded = useMemo(() => isEmbedded(), []);
  const [state, setState] = useState<AuthState>(() => {
    if (embedded) return { status: 'waiting' };
    const t = sessionStorage.getItem(STORAGE_KEY);
    tokenStore.current = t;
    return t ? { status: 'ready', token: t } : { status: 'login' };
  });
  const [engineLocale, setEngineLocale] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const setToken = useCallback(
    (token: string | null) => {
      tokenStore.current = token;
      setState(token ? { status: 'ready', token } : embedded ? { status: 'error', reason: 'no-token' } : { status: 'login' });
    },
    [embedded],
  );

  const requestToken = useCallback((type: 'ready' | 'token-request') => {
    window.parent.postMessage({ type: `${PREFIX}:${type}` }, '*');
  }, []);

  useEffect(() => {
    if (!embedded) return;
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const src = ev.source as Window | null;
      let fromWebAdmin: boolean;
      try {
        fromWebAdmin = !!src && (src === window.parent || src.parent === window.parent);
      } catch {
        fromWebAdmin = false;
      }
      if (!fromWebAdmin) return;
      const msg = ev.data as { type?: string; token?: string; locale?: string } | null;
      if (msg?.type !== `${PREFIX}:token` || typeof msg.token !== 'string' || !msg.token) return;
      if (msg.locale) setEngineLocale(msg.locale);
      setToken(msg.token);
    };
    window.addEventListener('message', onMessage);
    requestToken('ready');
    const timer = window.setTimeout(() => {
      if (!tokenStore.current) setState({ status: 'error', reason: 'no-token' });
    }, HANDSHAKE_TIMEOUT_MS);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
    };
  }, [embedded, attempt, requestToken, setToken]);

  const refreshToken = useCallback(() => {
    if (embedded) requestToken('token-request');
  }, [embedded, requestToken]);

  const api = useMemo(
    () =>
      createApi({
        baseUrl: './',
        getToken: () => tokenStore.current,
        onUnauthorized: () => refreshToken(),
      }),
    [refreshToken],
  );

  const login = useCallback(
    async (username: string, password: string) => {
      const res = await api.asg.POST('/v2/tokens', { body: { username, password } });
      const token = res.data?.token;
      if (!token) throw new Error('No token in the response');
      sessionStorage.setItem(STORAGE_KEY, token);
      setToken(token);
    },
    [api, setToken],
  );

  const logout = useCallback(() => {
    sessionStorage.removeItem(STORAGE_KEY);
    setToken(null);
  }, [setToken]);

  const retry = useCallback(() => {
    setState({ status: 'waiting' });
    setAttempt((a) => a + 1);
  }, []);

  const value = useMemo(
    () => ({ state, embedded, api, login, logout, retry, refreshToken, engineLocale }),
    [state, embedded, api, login, logout, retry, refreshToken, engineLocale],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}

export function useApi(): Api {
  return useAuth().api;
}
