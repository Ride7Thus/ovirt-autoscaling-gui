// Links to objects outside of this UI: in WebAdmin and in the UI of
// ovirt-provider-ovn. Embedded, a click asks the plugin to open the page in
// WebAdmin; a new tab, or this UI on its own, takes the href. ids in the texts
// of the service are replaced by such links (NamedText).
import { ExternalLinkAltIcon } from '@patternfly/react-icons';
import { useQuery } from '@tanstack/react-query';
import { Fragment, type MouseEvent, type ReactNode } from 'react';
import type { EngineItem } from '@asg-ui/shared';
import { openInWebAdmin, useAuth } from '../app/auth';
import { useKnownNames } from '../app/data';
import { splitIds } from '../app/format';
import { useT } from '../i18n';

export interface Target {
  /** the history token of WebAdmin */
  place: string;
  /** the UI behind this place, with the address in it */
  ui?: { path: string; hash: string };
}

const q = encodeURIComponent;
const ovn = (hash: string): Target => ({ place: 'ovn', ui: { path: '/ovirt-provider-ovn-ui/', hash } });
type InDataCenter = Pick<EngineItem, 'name' | 'dataCenter'>;
const dc = (x: InDataCenter) => (x.dataCenter ? `;dataCenter=${q(x.dataCenter)}` : '');

export const target = {
  // the list with only this one, where all the actions on it are
  vm: (name: string): Target => ({ place: `vms;search=${q(name)}` }),
  cluster: (name: string): Target => ({ place: `clusters-general;name=${q(name)}` }),
  // affinity groups have no page of their own: they are a tab of their cluster
  affinityGroups: (cluster: string): Target => ({ place: `clusters-affinity_groups;name=${q(cluster)}` }),
  host: (name: string): Target => ({ place: `hosts-general;name=${q(name)}` }),
  template: (name: string): Target => ({ place: `templates-general;name=${q(name)}` }),
  // names of networks and profiles repeat across data centers
  network: (x: InDataCenter): Target => ({ place: `networks-general;name=${q(x.name)}${dc(x)}` }),
  vnicProfile: (x: InDataCenter & Pick<EngineItem, 'network'>): Target => ({
    place: `vnicProfiles-virtual_machines;name=${q(x.name)}${dc(x)}${x.network ? `;network=${q(x.network)}` : ''}`,
  }),
  loadBalancer: (id: string) => ovn(`#/load-balancers/${q(id)}`),
  // pools have no page of their own: their members are a tab of the load balancer
  pool: (loadBalancerId: string) => ovn(`#/load-balancers/${q(loadBalancerId)}/members`),
  subnet: (id: string) => ovn(`#/subnets/${q(id)}`),
  securityGroup: (id: string) => ovn(`#/security-groups/${q(id)}`),
};

/** Whether the UI is installed next to this one; asked once. */
function useInstalled(path: string | undefined): boolean {
  const r = useQuery({
    queryKey: ['installed', path],
    queryFn: async () => (await fetch(`${path}healthz`)).ok,
    enabled: !!path,
    staleTime: Infinity,
    retry: false,
  });
  return !path || r.data === true;
}

/** The name of an object as a link to it, its id in the tooltip; plain text when its UI is not installed. */
export function ExternalLink({ to, id, label, children, testId }: { to: Target; id?: string; label?: string; children: ReactNode; testId?: string }) {
  const { embedded } = useAuth();
  const installed = useInstalled(to.ui?.path);
  const title = label ?? id;
  if (!installed) {
    return (
      <span title={title} data-testid={testId}>
        {children}
      </span>
    );
  }
  const onClick = (e: MouseEvent) => {
    e.stopPropagation();
    if (!embedded || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    openInWebAdmin(to);
  };
  return (
    <a href={to.ui ? to.ui.path + to.ui.hash : `/ovirt-engine/webadmin/#${to.place}`} target="_blank" rel="noopener" title={title} aria-label={label} onClick={onClick} data-testid={testId}>
      {children}
    </a>
  );
}

/** Next to the name of an instance, which leads to its page here: its VM in Compute -> Virtual Machines. */
export function OpenVm({ name }: { name: string }) {
  const { t } = useT();
  return (
    <ExternalLink to={target.vm(name)} label={t('instance.openVm', { name })} testId={`open-vm-${name}`}>
      <ExternalLinkAltIcon className="asg-open-vm" />
    </ExternalLink>
  );
}

/**
 * A text of the service (a reason, a cause, a warning) with the names of pools, load
 * balancers and VMs instead of their ids; `plain` without links, for tooltips.
 */
export function NamedText({ text, plain }: { text: string; plain?: boolean }) {
  const names = useKnownNames();
  return (
    <>
      {splitIds(text).map((part, i) => {
        const x = names.get(part);
        if (!x) return <Fragment key={i}>{part}</Fragment>;
        const to = plain ? undefined : x.kind === 'vm' ? target.vm(x.name) : x.kind === 'pool' ? x.loadBalancerId && target.pool(x.loadBalancerId) : target.loadBalancer(part);
        return to ? (
          <ExternalLink key={i} to={to} id={part}>
            {x.name}
          </ExternalLink>
        ) : (
          <span key={i} title={part}>
            {x.name}
          </span>
        );
      })}
    </>
  );
}
