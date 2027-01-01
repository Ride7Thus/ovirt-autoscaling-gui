// The affinity of groups: api.check_affinity and what the controller does with
// it (affinity.GroupAffinity), done at once as there is no controller. A rule
// gets the affinity group asg-<group> in the cluster of the VMs; existing
// affinity groups only get and lose the VMs of the group.
import type { Group, GroupAffinity, GroupAffinityGroup } from '@asg-ui/shared';
import type { Handler } from './autoscaling';
import { clusterOf } from './networks';
import { HttpError, notFound, type GroupAffinityGroupRec, type Session } from './state';

const unprocessable = (msg: string) => new HttpError(422, msg);

const MAX_NAME = 255;
const INVALID = /[^\p{L}0-9._-]/gu;

/** affinity.affinity_name: asg-<group>; with the id of the group when the engine does not take its name */
export function affinityName(group: string, groupId = 'new'): string {
  const name = `asg-${group}`;
  const safe = name.replace(INVALID, '-');
  return name.length <= MAX_NAME && safe === name ? name : `${safe.slice(0, MAX_NAME - 37)}-${groupId}`;
}

/** The model_validator of GroupAffinity (a 422 with a list, like FastAPI), and the setting with all its keys as the service stores it. */
export function affinitySetting(a: GroupAffinity | null | undefined): Required<GroupAffinity> | null {
  if (!a) return null;
  const value = (msg: string) => Object.assign(new HttpError(422, ''), { detail: [{ loc: ['body', 'affinity'], msg: `Value error, ${msg}`, type: 'value_error' }] });
  const ids = a.affinity_group_ids ?? [];
  if (!a.rule === !ids.length) throw value('affinity: either rule or affinity_group_ids');
  if (a.enforcing && !a.rule) throw value('affinity: enforcing goes with rule; an existing affinity group has its own');
  if (new Set(ids).size !== ids.length) throw value('affinity_group_ids: every affinity group may be given once');
  return { rule: a.rule ?? null, enforcing: a.enforcing ?? false, affinity_group_ids: ids };
}

/** api.check_affinity: 422, 409 for a taken name; returns the warnings */
export function checkAffinity(s: Session, affinity: GroupAffinity | null | undefined, templateId: string, ref: string, groupName: string, maxSize: number, groupId?: string): string[] {
  if (!affinity) return [];
  const cluster = clusterOf(s, templateId, ref);
  /** names of the hard "on different hosts" rules */
  const spread: string[] = [];
  if (affinity.rule) {
    const name = affinityName(groupName, groupId);
    const taken = [...s.engine.affinityGroups.values()].find((x) => x.name === name);
    if (taken && !s.groupAffinityGroups.some((r) => r.affinity_group_id === taken.id && r.group === groupId)) {
      throw new HttpError(409, `The engine has an affinity group ${name} that is not the group's: rename it, or the group`);
    }
    if (affinity.rule === 'spread' && affinity.enforcing) spread.push(name);
  }
  for (const id of affinity.affinity_group_ids ?? []) {
    const found = s.engine.affinityGroups.get(id);
    if (!found || found.cluster !== cluster.name) throw unprocessable(`The cluster ${cluster.id} the VMs are launched in has no affinity group ${id}`);
    if (s.groupAffinityGroups.some((r) => r.affinity_group_id === id)) {
      throw unprocessable(`Affinity group ${found.name} is the one the service keeps for an autoscaling group: only the VMs of that group may be in it`);
    }
    if (found.rule === 'spread' && found.enforcing) spread.push(found.name);
  }
  const hosts = [...s.engine.hosts.values()].filter((h) => h.cluster === cluster.name).length;
  if (!spread.length || hosts >= maxSize) return [];
  return [
    `Affinity group ${spread.join(', ')} runs every VM on a host of its own, and the cluster has ${hosts} host(s) for a max_size of ${maxSize}: the VMs beyond ${hosts} wait until a host is free`,
  ];
}

/** affinity group ids of the setting of a group its instances are in, with their counts */
function usage(s: Session, groupId: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const i of s.instances.values()) {
    if (i.autoscaling_group_id !== groupId) continue;
    for (const id of i.affinity_group_ids ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/**
 * GroupAffinity.reconcile, sync_members and remove_unused: the affinity group of the rule in the
 * cluster the VMs are launched in, the VMs of that cluster in the affinity groups of the setting,
 * those of a former setting or cluster gone once no VM is in them.
 */
export function reconcileAffinity(s: Session, g: Group) {
  const a = g.marked_for_deletion ? null : g.affinity;
  const cluster = clusterOf(s, g.launch_template_id, g.launch_template_version ?? '$Default');
  const own = (r: GroupAffinityGroupRec) => r.group === g.id;
  for (const r of s.groupAffinityGroups) if (own(r) && (!a?.rule || r.cluster_id !== cluster.id)) r.current = false;
  let targets = a?.affinity_group_ids ?? [];
  if (a?.rule) {
    const name = affinityName(g.name, g.id);
    let row = s.groupAffinityGroups.find((r) => own(r) && r.cluster_id === cluster.id);
    for (const r of s.groupAffinityGroups.filter((x) => own(x) && x !== row && x.name === name)) {
      // affinity group names are unique in the engine: the one of the current cluster gets it
      r.name = `${name.slice(0, MAX_NAME - 9)}-${r.id.slice(0, 8)}`;
      s.engine.affinityGroups.get(r.affinity_group_id)!.name = r.name;
    }
    if (!row) {
      row = { id: s.uuid6(), group: g.id, cluster_id: cluster.id!, affinity_group_id: s.uuid6(), name, current: true };
      s.groupAffinityGroups.push(row);
    }
    Object.assign(row, { name, current: true });
    s.engine.affinityGroups.set(row.affinity_group_id, { id: row.affinity_group_id, name, cluster: cluster.name, rule: a.rule, enforcing: a.enforcing ?? false });
    targets = [row.affinity_group_id];
  }
  const former = new Set(a?.rule ? s.groupAffinityGroups.filter((r) => own(r) && !r.current).map((r) => r.affinity_group_id) : []);
  for (const i of s.instances.values()) {
    if (i.autoscaling_group_id !== g.id) continue;
    const have = i.affinity_group_ids ?? [];
    const wanted = s.vms.get(i.instance_id)?.cluster === cluster.name ? targets : have.filter((id) => former.has(id));
    if (wanted.length || have.length) i.affinity_group_ids = [...wanted];
  }
  const counts = usage(s, g.id);
  s.groupAffinityGroups = s.groupAffinityGroups.filter((r) => {
    const keep = !own(r) || r.current || (counts.get(r.affinity_group_id) ?? 0) > 0;
    if (!keep) s.engine.affinityGroups.delete(r.affinity_group_id);
    return keep;
  });
}

export const affinityHandlers: Record<string, Handler> = {
  list_group_affinity_groups: (s, r) => {
    const g = s.groups.get(r.params.group_id);
    if (!g) throw notFound('Group');
    const counts = usage(s, g.id);
    const rows = s.groupAffinityGroups.filter((x) => x.group === g.id).sort((a, b) => Number(b.current) - Number(a.current));
    const body: GroupAffinityGroup[] = rows.map((x) => ({
      cluster_id: x.cluster_id,
      affinity_group_id: x.affinity_group_id,
      name: x.name,
      current: x.current,
      instances: counts.get(x.affinity_group_id) ?? 0,
    }));
    return { status: 200, body };
  },
};
