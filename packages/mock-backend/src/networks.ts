// The networks of groups (network_interfaces): api.check_networks and what the
// controller does with them (networks.GroupNetworks), done at once as there is
// no controller. A NIC on a network gets the vNIC profile asg-<group>-<nic>
// with the security groups of the NIC; a profile of a former network or NIC
// stays while VMs use it.
import type { Group, GroupVnicProfile, NetworkInterface } from '@asg-ui/shared';
import type { Handler } from './autoscaling';
import { resolveVersion } from './launch';
import { HttpError, notFound, type GroupProfileRec, type Session } from './state';

const unprocessable = (msg: string) => new HttpError(422, msg);

/** networks.profile_name: asg-<group>-<nic>, the id of the group when the name is too long */
export function profileName(group: string, groupId: string | undefined, nic: string): string {
  const name = `asg-${group}-${nic}`;
  return name.length <= 256 || !groupId ? name : `asg-${groupId}-${nic}`;
}

/** The cluster (name and id) the VMs of a launch template version start in. */
export function clusterOf(s: Session, templateId: string, ref: string): { name?: string; id?: string } {
  const v = resolveVersion(s, templateId, ref);
  if (!v) return {};
  const name = v.cluster_id ? s.engine.clusters.get(v.cluster_id)?.name : s.templates.get(v.template_id)?.cluster;
  return { name, id: v.cluster_id ?? s.engineId('clusters', name) };
}

/** A vNIC profile of the engine on the network with the name, with the group it belongs to. */
function profileNamed(s: Session, networkName: string, name: string) {
  return [...s.engine.vnicProfiles.values()].find((p) => p.network === networkName && p.name === name);
}

/** api.check_network_interfaces and the model validators: 422 as FastAPI gives them */
function checkShape(interfaces: NetworkInterface[]) {
  const value = (msg: string) => Object.assign(new HttpError(422, ''), { detail: [{ loc: ['body'], msg: `Value error, ${msg}`, type: 'value_error' }] });
  const nics = interfaces.map((x) => x.nic);
  if (new Set(nics).size !== nics.length) throw value('network_interfaces: every NIC may be given once');
  for (const x of interfaces) {
    const sgs = x.security_group_ids ?? [];
    if (new Set(sgs).size !== sgs.length) throw value('security_group_ids: every security group may be given once');
  }
}

/** api.check_networks */
export function checkNetworks(s: Session, interfaces: NetworkInterface[] | undefined, templateId: string, ref: string, groupName: string, groupId?: string) {
  if (!interfaces?.length) return;
  checkShape(interfaces);
  const cluster = clusterOf(s, templateId, ref);
  for (const x of interfaces) {
    const net = s.engine.networks.get(x.network_id);
    if (!net) throw unprocessable(`${x.nic}: network ${x.network_id} does not exist`);
    // the service names the cluster by its id
    if (net.clusters && !(cluster.name && net.clusters.includes(cluster.name))) {
      throw unprocessable(`${x.nic}: network ${net.name} is not attached to the cluster ${cluster.id} the VMs are launched in`);
    }
    const name = profileName(groupName, groupId, x.nic);
    const taken = profileNamed(s, net.name, name);
    if (taken && (!groupId || !s.groupProfiles.some((p) => p.vnic_profile_id === taken.id && p.group === groupId))) {
      throw new HttpError(409, `${x.nic}: network ${net.name} has a vNIC profile ${name} that is not the group's: rename it, or the group`);
    }
    if (!x.security_group_ids?.length) continue;
    if (!net.external) throw unprocessable(`${x.nic}: security groups need an external network of ovirt-provider-ovn, ${net.name} is not`);
    if (!s.providerConfigured) throw new HttpError(502, 'Security groups need ovirt-provider-ovn: see [LOAD_BALANCING]');
    const named = s.provider.networks.filter((n) => n.name === net.name);
    if (named.length !== 1) throw unprocessable(`${x.nic}: ovirt-provider-ovn has ${named.length} networks named ${net.name}, one is needed to check the security groups`);
    if (!named[0].port_security_enabled) throw unprocessable(`${x.nic}: network ${net.name} has no port security at ovirt-provider-ovn: security groups do not apply on it`);
    for (const id of x.security_group_ids) {
      if (!s.provider.security_groups.some((g) => g.id === id)) throw unprocessable(`Security group ${id} does not exist at ovirt-provider-ovn`);
    }
  }
}

/** vNIC profile ids in use by the instances of a group, with their counts */
function usage(s: Session, groupId: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const i of s.instances.values()) {
    if (i.autoscaling_group_id !== groupId) continue;
    for (const id of Object.values(i.vnic_profile_ids ?? {})) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** Drops the profiles no VM uses any more: of former networks or NICs, of groups that are gone. */
function removeUnused(s: Session) {
  s.groupProfiles = s.groupProfiles.filter((p) => {
    const keep = (p.current && s.groups.has(p.group)) || (usage(s, p.group).get(p.vnic_profile_id) ?? 0) > 0;
    if (!keep) s.engine.vnicProfiles.delete(p.vnic_profile_id);
    return keep;
  });
}

/**
 * GroupNetworks.reconcile and sync_ports: a profile for every NIC of the group (a new one when
 * its network changed), named after the group, with the security groups of the NIC; the
 * ports of the running VMs get them at once.
 */
export function reconcileNetworks(s: Session, g: Group) {
  const wanted = g.marked_for_deletion ? [] : (g.network_interfaces ?? []);
  for (const p of s.groupProfiles) {
    if (p.group !== g.id || !p.current) continue;
    if (!wanted.some((x) => x.nic === p.nic && x.network_id === p.network_id)) p.current = false;
  }
  for (const x of wanted) {
    const net = s.engine.networks.get(x.network_id)!;
    const sgs = x.security_group_ids?.length ? [...x.security_group_ids] : null;
    let row = s.groupProfiles.find((p) => p.group === g.id && p.current && p.nic === x.nic);
    // back on a former network: its profile (found by name in the engine) is the group's again
    const former = s.groupProfiles.find((p) => p.group === g.id && !p.current && p.nic === x.nic && p.network_id === x.network_id);
    if (!row && former) {
      former.current = true;
      row = former;
    }
    if (!row) {
      const id = s.uuid5();
      row = { id: s.uuid5(), group: g.id, nic: x.nic, network_id: x.network_id, vnic_profile_id: id, name: '', security_group_ids: null, ports_security_group_ids: null, current: true };
      s.groupProfiles.push(row);
    }
    row.name = profileName(g.name, g.id, x.nic);
    row.security_group_ids = sgs;
    row.ports_security_group_ids = sgs;
    // the engine profile (its description, MARKER + the group id, is kept as groupProfiles)
    s.engine.vnicProfiles.set(row.vnic_profile_id, { id: row.vnic_profile_id, name: row.name, network: net.name });
  }
  removeUnused(s);
}

const out = (p: GroupProfileRec, counts: Map<string, number>): GroupVnicProfile => ({
  nic: p.nic,
  network_id: p.network_id,
  vnic_profile_id: p.vnic_profile_id,
  name: p.name,
  security_group_ids: p.security_group_ids,
  ports_security_group_ids: p.ports_security_group_ids,
  current: p.current,
  instances: counts.get(p.vnic_profile_id) ?? 0,
});

export const networkHandlers: Record<string, Handler> = {
  list_group_vnic_profiles: (s, r) => {
    const g = s.groups.get(r.params.group_id);
    if (!g) throw notFound('Group');
    const counts = usage(s, g.id);
    // network_crud.group_profiles: the current first, then by NIC
    const rows = s.groupProfiles.filter((p) => p.group === g.id).sort((a, b) => Number(b.current) - Number(a.current) || a.nic.localeCompare(b.nic));
    return { status: 200, body: rows.map((p) => out(p, counts)) };
  },
};
