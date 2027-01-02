// The load balancers the service makes for groups (load_balancer of a group), as
// api.check_group_balancer and group_lb.GroupBalancers handle them, done at once as there is no
// controller: asg-<group> with a pool per protocol and port of the VMs, attached to the group,
// and a listener per port. A network one is Active at once; an application one stays Creating,
// as nobody starts its nodes. Without load_balancer, or with the group, it is deleted once its
// members have drained: here it stays Deleting while it has some.
import type { Group, GroupLoadBalancer, LoadBalancerListener } from '@asg-ui/shared';
import type { Handler } from './autoscaling';
import { addMember, drain, nicWarnings, registered } from './balancing';
import { HttpError, notFound, type AttachmentRec, type GroupBalancerRec, type Session } from './state';

/** The provider object has the operator the service gives. */
const OPERATOR = { name: 'Autoscaling' };

const invalid = (msg: string) => Object.assign(new HttpError(422, ''), { detail: [{ loc: ['body', 'load_balancer'], msg: `Value error, ${msg}`, type: 'value_error' }] });

/** The model validators of GroupLoadBalancer, with the defaults filled in. */
export function balancerSetting(b: GroupLoadBalancer | null | undefined): GroupLoadBalancer | null {
  if (!b) return null;
  const allowed = b.type === 'application' ? ['HTTP', 'HTTPS'] : ['TCP', 'UDP'];
  for (const l of b.listeners) {
    if ((l.protocol === 'HTTPS') !== !!l.certificate_id) throw invalid('certificate_id: HTTPS needs one, the other protocols have none');
    if (!allowed.includes(l.protocol)) throw invalid(`listeners: ${b.type} load balancers have ${allowed.join(' and ')}`);
  }
  const ports = b.listeners.map((l) => `${l.protocol === 'UDP'}:${l.port}`);
  if (new Set(ports).size !== ports.length) throw invalid('listeners: every port may be given once');
  const h = b.health_check;
  if (h && (h.timeout ?? 5) > (h.interval ?? 10)) throw invalid('health_check: timeout must not be more than interval');
  if (h && h.type !== 'HTTP' && (h.path || h.expected_codes)) throw invalid('health_check: path and expected_codes go with HTTP');
  if (b.type === 'network' && b.algorithm) throw invalid('algorithm: network load balancers have none to choose');
  if (b.type === 'network' && h && h.type === 'HTTP') throw invalid('health_check: network load balancers check TCP');
  return {
    type: b.type,
    subnet_id: b.subnet_id,
    member_subnet_id: b.member_subnet_id ?? null,
    listeners: b.listeners.map((l) => ({ ...l, certificate_id: l.certificate_id ?? null })),
    algorithm: b.algorithm ?? null,
    health_check: h ? { type: 'TCP', path: null, expected_codes: null, interval: 10, timeout: 5, healthy_threshold: 3, unhealthy_threshold: 3, ...h } : null,
    deregistration_delay: b.deregistration_delay ?? 300,
  };
}

/** api.check_group_balancer: 422 / 502; returns the warnings. `g`: the group as it will be. */
export function checkBalancer(s: Session, b: GroupLoadBalancer | null, g: Group): string[] {
  if (!b) return [];
  const p = s.provider;
  if (!s.providerConfigured) throw new HttpError(502, 'The load balancers are not configured: see [LOAD_BALANCING]');
  if (b.type === 'application' && !p.providers.some((x) => x.name === 'envoy')) {
    throw new HttpError(422, 'The service at [LOAD_BALANCING] keystone-url makes no application load balancers: that takes ovirt-loadbalancing-provider');
  }
  for (const id of [b.subnet_id, b.member_subnet_id]) {
    if (id && !p.subnets.some((x) => x.id === id)) throw new HttpError(422, `Subnet ${id} does not exist at ovirt-provider-ovn`);
  }
  for (const id of b.listeners.map((l) => l.certificate_id)) {
    if (!id) continue;
    const c = p.certificates.find((x) => x.id === id);
    if (!c) throw new HttpError(422, `Certificate ${id} does not exist at ovirt-provider-ovn`);
    if (c.operator) throw new HttpError(422, `Certificate ${c.name} is managed by ${c.operator.name}: only its user may put it on a listener`);
  }
  const subnet = p.subnets.find((x) => x.id === (b.member_subnet_id ?? b.subnet_id))!;
  const warnings = nicWarnings(s, g, p.networks.find((x) => x.id === subnet.network_id)?.name);
  if (b.type === 'application' && !(g.network_interfaces ?? []).some((n) => n.security_group_ids?.length)) {
    warnings.push('No NIC of the group has security groups: the default one of the network has to let the nodes of the load balancer in to the VMs');
  }
  if (g.health_check_type === 'lb' && !b.health_check) warnings.push('The load balancer has no health check: the lb health check of the group only sees the VMs');
  return warnings;
}

/** type and subnet_id cannot be changed. */
export function checkChange(before: GroupLoadBalancer | null | undefined, after: GroupLoadBalancer | null) {
  if (!before || !after) return;
  for (const key of ['type', 'subnet_id'] as const) {
    if (before[key] !== after[key]) throw new HttpError(422, `load_balancer: ${key} cannot be changed. Remove the load balancer (null) and make a new one, which gets another address`);
  }
}

/** Another address of the subnet for every load balancer, from .200 up. */
function freeAddress(s: Session, subnetId: string): string {
  const prefix = s.provider.subnets.find((x) => x.id === subnetId)!.cidr.split('/')[0].split('.').slice(0, 3).join('.');
  const taken = new Set(s.provider.loadbalancers.map((x) => x.vip_address));
  let n = 200;
  while (taken.has(`${prefix}.${n}`)) n++;
  return `${prefix}.${n}`;
}

const poolName = (l: LoadBalancerListener) => `${l.protocol === 'HTTPS' ? 'HTTP' : l.protocol}-${l.target_port}`;

const attachmentsOf = (s: Session, row: GroupBalancerRec) => [...s.lbAttachments.values()].filter((a) => a.group_balancer_id === row.id);

/** The pool leaves the group: its members drain, and without any it is gone. */
function detachPool(s: Session, a: AttachmentRec, now: string) {
  const mine = s.lbMembers.filter((m) => m.attachment_id === a.id);
  for (const m of mine) drain(s, m, now);
  if (mine.length) Object.assign(a, { state: 'Removing', updated_at: now });
  else {
    s.lbAttachments.delete(a.id);
    s.provider.pools = s.provider.pools.filter((x) => x.id !== a.pool_id);
  }
}

/** What the next cycle of the controller makes of the setting of the group. */
export function reconcileBalancer(s: Session, g: Group) {
  const b = g.marked_for_deletion ? null : (g.load_balancer ?? null);
  const p = s.provider;
  const now = s.now(0);
  let row = s.groupBalancers.find((x) => x.group === g.id && x.current);
  if (!b) {
    if (!row) return;
    Object.assign(row, { current: false, state: 'Deleting', state_reason: null });
    for (const a of attachmentsOf(s, row)) detachPool(s, a, now);
    if (attachmentsOf(s, row).length) return;
    const gone = row;
    s.groupBalancers = s.groupBalancers.filter((x) => x !== gone);
    p.loadbalancers = p.loadbalancers.filter((x) => x.id !== gone.loadbalancer_id);
    p.listeners = p.listeners.filter((x) => x.loadbalancers[0]?.id !== gone.loadbalancer_id);
    return;
  }
  const name = `asg-${g.name}`;
  if (!row) {
    const application = b.type === 'application';
    const vip = freeAddress(s, b.subnet_id);
    row = {
      id: s.uuid7(),
      group: g.id,
      current: true,
      loadbalancer_id: s.uuid7(),
      name,
      vip_address: vip,
      vip_port_id: s.uuid7(),
      state: application ? 'Creating' : 'Active',
      state_reason: application ? 'No node serves yet' : null,
      security_group_id: application ? s.uuid7() : null,
    };
    s.groupBalancers.push(row);
    p.loadbalancers.push({ id: row.loadbalancer_id!, name, vip_address: vip, vip_subnet_id: b.subnet_id, provisioning_status: application ? 'PENDING_CREATE' : 'ACTIVE', operating_status: application ? 'OFFLINE' : 'ONLINE', provider: application ? 'envoy' : 'ovn', operator: OPERATOR });
  }
  const lb = { id: row.loadbalancer_id! };
  row.name = p.loadbalancers.find((x) => x.id === lb.id)!.name = name;

  const wanted = new Map(b.listeners.map((l) => [poolName(l), l]));
  for (const a of attachmentsOf(s, row)) {
    const pool = p.pools.find((x) => x.id === a.pool_id);
    if (!pool || !wanted.has(pool.name)) detachPool(s, a, now);
  }
  for (const [key, l] of wanted) {
    let pool = p.pools.find((x) => x.loadbalancers[0]?.id === lb.id && x.name === key);
    if (!pool) {
      pool = { id: s.uuid7(), name: key, protocol: key.split('-')[0], lb_algorithm: '', healthmonitor_id: null, listeners: [], loadbalancers: [lb], members: [] };
      p.pools.push(pool);
    }
    pool.lb_algorithm = b.type === 'application' ? (b.algorithm ?? 'ROUND_ROBIN') : 'SOURCE_IP_PORT';
    pool.healthmonitor_id = b.health_check ? (pool.healthmonitor_id ?? s.uuid7()) : null;
    pool.listeners = [];
    const poolId = pool.id;
    const subnet = b.member_subnet_id ?? b.subnet_id;
    const attached = attachmentsOf(s, row).find((a) => a.pool_id === poolId);
    if (attached) {
      Object.assign(attached, { subnet_id: subnet, deregistration_delay: b.deregistration_delay });
      continue;
    }
    const a: AttachmentRec = {
      id: s.uuid7(),
      autoscaling_group_id: g.id,
      pool_id: poolId,
      loadbalancer_id: lb.id,
      protocol_port: l.target_port,
      subnet_id: subnet,
      deregistration_delay: b.deregistration_delay ?? 300,
      group_balancer_id: row.id,
      state: 'Added',
      created_at: now,
      updated_at: now,
    };
    s.lbAttachments.set(a.id, a);
    for (const i of s.instances.values()) if (i.autoscaling_group_id === g.id && registered(i)) addMember(s, a, i, undefined, now);
  }
  const before = p.listeners.filter((x) => x.loadbalancers[0]?.id === lb.id);
  p.listeners = p.listeners.filter((x) => !before.includes(x));
  for (const l of b.listeners) {
    const pool = p.pools.find((x) => x.loadbalancers[0]?.id === lb.id && x.name === poolName(l))!;
    const label = `${l.protocol}-${l.port}`;
    const x = {
      id: before.find((y) => y.name === label)?.id ?? s.uuid7(),
      name: label,
      protocol: l.protocol === 'HTTPS' ? 'TERMINATED_HTTPS' : l.protocol,
      protocol_port: l.port,
      default_pool_id: pool.id,
      loadbalancers: [lb],
    };
    p.listeners.push(x);
    pool.listeners.push({ id: x.id });
  }
}

/** The pools of the load balancer of a group follow its setting (409). */
export function refuseOwn(a: AttachmentRec) {
  if (a.group_balancer_id) throw new HttpError(409, 'The pool is of the load balancer the service makes for the group: change load_balancer of the group');
}

export const groupBalancerHandlers: Record<string, Handler> = {
  list_group_balancers: (s, r) => {
    if (!s.groups.has(r.params.group_id)) throw notFound('Group');
    const rows = s.groupBalancers.filter((x) => x.group === r.params.group_id).sort((a, b) => Number(b.current) - Number(a.current));
    return { status: 200, body: rows.map(({ group: _g, ...x }) => x) };
  },
};
