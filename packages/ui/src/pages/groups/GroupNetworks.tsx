// The networks of a group on its General tab: the NICs with their networks and
// security groups, and the vNIC profiles the service keeps for them (current
// ones and those of a former network or NIC still used by VMs).
import { Tooltip } from '@patternfly/react-core';
import type { Group, GroupVnicProfile } from '@asg-ui/shared';
import { useCatalog, useGroupVnicProfiles, useProviderCatalog } from '../../app/data';
import { Mono, Muted, Tag } from '../../components/Bits';
import { ExternalLink, target } from '../../components/External';
import { useT } from '../../i18n';

/** Names of the networks and security groups, ids where the catalogs do not give them. */
function useNames() {
  const catalog = useCatalog();
  const provider = useProviderCatalog();
  const networks = catalog.data?.networks ?? [];
  return {
    item: (id: string) => catalog.byId.get(id),
    // with the data center when another network has the name
    network: (id: string) => {
      const n = catalog.byId.get(id);
      if (!n) return id.slice(0, 8);
      return n.dataCenter && networks.filter((x) => x.name === n.name).length > 1 ? `${n.name} — ${n.dataCenter}` : n.name;
    },
    group: (id: string) => provider.securityGroups.get(id)?.name || id.slice(0, 8),
    knownGroup: (id: string) => provider.securityGroups.has(id),
  };
}

function NetworkLink({ id }: { id: string }) {
  const names = useNames();
  const n = names.item(id);
  if (!n) return <Mono title={id}>{names.network(id)}</Mono>;
  return (
    <ExternalLink to={target.network(n)} id={id}>
      {names.network(id)}
    </ExternalLink>
  );
}

/** A vNIC profile of the service by the name it has; the network gives its place when the list of the engine is older than the profile. */
function ProfileLink({ name, id, networkId }: { name?: string | null; id: string; networkId?: string }) {
  const names = useNames();
  const p = names.item(id);
  const n = networkId ? names.item(networkId) : undefined;
  const shown = name ?? p?.name;
  if (!shown) return <Mono>{id}</Mono>;
  return (
    <ExternalLink to={target.vnicProfile({ name: shown, dataCenter: p?.dataCenter ?? n?.dataCenter, network: p?.network ?? n?.name })} id={id}>
      <Mono>{shown}</Mono>
    </ExternalLink>
  );
}

function SecurityGroups({ ids, testId }: { ids: string[] | null | undefined; testId: string }) {
  const { t } = useT();
  const names = useNames();
  if (!ids?.length) return <Muted>{t('group.sgDefault')}</Muted>;
  return (
    <span className="asg-tags" data-testid={testId}>
      {ids.map((id) => (
        <Tag key={id} color="blue">
          {names.knownGroup(id) ? (
            <ExternalLink to={target.securityGroup(id)} id={id}>
              {names.group(id)}
            </ExternalLink>
          ) : (
            <span title={id}>{names.group(id)}</span>
          )}
        </Tag>
      ))}
    </span>
  );
}

/** "nic1 → prod-frontend: web-http ssh-admin", one line per NIC. */
export function GroupNics({ group }: { group: Group }) {
  const { t } = useT();
  const nics = group.network_interfaces ?? [];
  if (!nics.length) return <Muted>{t('group.networksNone')}</Muted>;
  return (
    <div data-testid="group-networks">
      {nics.map((x) => (
        <div key={x.nic} data-testid={`group-network-${x.nic}`}>
          <Mono>{x.nic}</Mono> → <NetworkLink id={x.network_id} />: <SecurityGroups ids={x.security_group_ids} testId={`group-network-${x.nic}-sg`} />
        </div>
      ))}
    </div>
  );
}

const same = (a: string[] | null | undefined, b: string[] | null | undefined) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());

/** The profiles of the service: name, NIC, network, security groups, VMs on it; former ones marked. */
export function GroupProfiles({ profiles }: { profiles: GroupVnicProfile[] | undefined }) {
  const { t } = useT();
  const names = useNames();
  if (!profiles?.length) return <Muted>—</Muted>;
  return (
    <div data-testid="group-vnic-profiles">
      {profiles.map((p) => (
        <div key={`${p.nic}-${p.network_id}-${p.vnic_profile_id}`} data-testid={`group-vnic-profile-${p.current ? 'current' : 'former'}-${p.nic}`}>
          {p.name && p.vnic_profile_id ? <ProfileLink name={p.name} id={p.vnic_profile_id} networkId={p.network_id} /> : p.name ? <Mono>{p.name}</Mono> : <Muted>{t('group.profilePending')}</Muted>}{' '}
          <Muted>
            (<NetworkLink id={p.network_id} />)
          </Muted>{' '}
          <Muted>{t('group.profileInstances', { n: p.instances ?? 0 })}</Muted>{' '}
          {!p.current && (
            <Tooltip content={t('group.profileFormerHelp')}>
              <span>
                <Tag color="gold">{t('group.profileFormer')}</Tag>
              </span>
            </Tooltip>
          )}
          {p.current && p.security_group_ids && !same(p.security_group_ids, p.ports_security_group_ids) && (
            <Tooltip content={t('group.portsPendingHelp', { groups: (p.ports_security_group_ids ?? []).map(names.group).join(', ') || t('group.sgDefault') })}>
              <span>
                <Tag color="orange">{t('group.portsPending')}</Tag>
              </span>
            </Tooltip>
          )}
        </div>
      ))}
    </div>
  );
}

/** The profiles of the group an instance was launched with: "nic1: asg-web-nic1", marked when former. */
export function InstanceProfiles({ groupId, profileIds }: { groupId: string | null | undefined; profileIds: Record<string, string> }) {
  const profiles = useGroupVnicProfiles(groupId ?? undefined);
  const byId = new Map((profiles.data ?? []).filter((p) => p.vnic_profile_id).map((p) => [p.vnic_profile_id!, p]));
  const former = new Set((profiles.data ?? []).filter((p) => !p.current && p.vnic_profile_id).map((p) => p.vnic_profile_id!));
  return (
    <span data-testid="instance-vnic-profiles">
      {Object.entries(profileIds).map(([nic, id]) => (
        <div key={nic}>
          <Mono>{nic}</Mono>: <ProfileLink name={byId.get(id)?.name} id={id} networkId={byId.get(id)?.network_id} /> <NetworkMark profileIds={{ [nic]: id }} former={former} />
        </div>
      ))}
    </span>
  );
}

/** "former network": the instance is on a profile of the group that is not current. */
export function NetworkMark({ profileIds, former }: { profileIds: Record<string, string> | null | undefined; former: Set<string> | undefined }) {
  const { t } = useT();
  if (!former?.size || !Object.values(profileIds ?? {}).some((id) => former.has(id))) return null;
  return (
    <Tooltip content={t('instance.networkOldHelp')}>
      <span data-testid="instance-network-old">
        <Tag color="gold">{t('instance.networkOld')}</Tag>
      </span>
    </Tooltip>
  );
}
