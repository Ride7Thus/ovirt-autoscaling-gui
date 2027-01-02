// Managed objects: groups (with their instances), launch templates and notification
// targets another service made for itself (`operator`). The lists leave them out until
// "Show managed" is switched on, one switch for all lists, remembered. They open by a
// link at any time, read only: the service refuses changes of anybody else (403).
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { Operator } from '@asg-ui/shared';

const KEY = 'asg-ui.managed';

const Ctx = createContext<{ show: boolean; setShow(v: boolean): void }>({ show: false, setShow: () => {} });

export function ManagedProvider({ children }: { children: ReactNode }) {
  const [show, setShowState] = useState(() => localStorage.getItem(KEY) === '1');
  const value = useMemo(
    () => ({
      show,
      setShow: (v: boolean) => {
        localStorage.setItem(KEY, v ? '1' : '0');
        setShowState(v);
      },
    }),
    [show],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useShowManaged() {
  return useContext(Ctx);
}

/** An operator is set: nothing of the object can be changed here. */
export const isManaged = (x: { operator?: Operator | null } | undefined): boolean => !!x?.operator;

/** What the groups of people can use: nothing managed, except what is in use already. */
export function usable<T extends { id: string; operator?: Operator | null }>(items: T[] | undefined, current?: string | null): T[] {
  return (items ?? []).filter((x) => !x.operator || x.id === current);
}

/** Where the url of an operator leads: a page of this host (path and #/route apart, for WebAdmin) or of another one. */
export function operatorTarget(operator: Operator): { href: string; place?: string; ui?: { path: string; hash: string } } | undefined {
  const { url, webadmin_place: place } = operator;
  if (!url || /\s/.test(url)) return undefined;
  if (/^https?:\/\//i.test(url)) return { href: url };
  // a path of the engine host, nothing that leads to another one or runs a script
  if (!/^\/(?![/\\])/.test(url)) return undefined;
  const at = url.indexOf('#');
  const path = (at < 0 ? url : url.slice(0, at)).split('?')[0];
  const hash = at < 0 ? '#/' : url.slice(at);
  return place ? { href: url, place, ui: { path, hash } } : { href: url };
}
