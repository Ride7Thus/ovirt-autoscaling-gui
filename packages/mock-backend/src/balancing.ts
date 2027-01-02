// Stage 9 of the API v2 as ovirt_autoscaling/api/app.py and db/lb_crud.py handle
// it: load balancer pools of ovirt-provider-ovn attached to a group, their
// members, set-health, enter / exit standby. There is no controller, but what
// it would do on its next cycle happens at once where the UI needs to see it:
// attaching a pool registers the instances in service (members InService);
// detaching it, entering standby and detaching an instance drain the members
// (Draining until the deregistration delay ends) and stay there. An Unhealthy
// instance is not replaced; exit-standby leaves the instance Pending.
//
// The fake provider (Keystone v2.0 token auth, Octavia lists, networking
// lists) is served by server.ts from Session.provider with the builders below.
import type { Group, Instance, LoadBalancerAttachment, LoadBalancerMember } from '@asg-ui/shared';
import type { Handler } from './autoscaling';
import { refuseOwn } from './groupBalancers';
import { DEFAULT_VERSION, resolveVersion } from './launch';
import { addActivity } from './lifecycle';
import { HttpError, notFound, type AttachmentRec, type Session } from './state';

const ok = (body: unknown, status = 200) => ({ status, body });
const isoPlus = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Status of an instance that is in the group but serves no more (lifecycle.NOT_SERVING). */
const NOT_SERVING = ['failed', 'terminating', 'standby', 'detaching'];

function group(s: Session, id: string): Group {
  const g = s.groups.get(id);
  if (!g) throw notFound('Group');
  return g;
}

function instance(s: Session, vmId: string): Instance {
  const i = s.instances.get(vmId);
  if (!i) throw notFound('Instance');
  return i;
}

function attachment(s: Session, id: string): AttachmentRec {
  const a = s.lbAttachments.get(id);
  if (!a) throw notFound('Load balancer attachment');
  return a;
}

const vmName = (s: Session, i: Instance) => s.vms.get(i.instance_id)?.name ?? i.instance_id;
const inService = (i: Instance) => i.lifecycle_state === 'InService' && !NOT_SERVING.includes(i.status);
/** What has members: in service, also under the termination notice (it still serves). */
export const registered = (i: Instance) => i.lifecycle_state === 'InService' || i.lifecycle_state === 'InService:TerminationNotice';

export function attachmentOut(s: Session, a: AttachmentRec, warnings?: string[]): LoadBalancerAttachment {
  const members: Record<string, number> = {};
  for (const m of s.lbMembers) if (m.attachment_id === a.id) members[m.state] = (members[m.state] ?? 0) + 1;
  return warnings ? { ...a, members, warnings } : { ...a, members };
}

/** The address of a VM in a subnet: its order among the instances, from .21 up. */
function addressOf(s: Session, vmId: string, subnetId: string | null | undefined): string {
  const cidr = s.provider.subnets.find((x) => x.id === subnetId)?.cidr ?? '10.0.0.0/24';
  const prefix = cidr.split('/')[0].split('.').slice(0, 3).join('.');
  return `${prefix}.${21 + [...s.instances.keys()].indexOf(vmId)}`;
}

/** Registers an instance in the pool of an attachment (POST member at the provider). */
export function addMember(s: Session, a: AttachmentRec, i: Instance, operating?: string | null, at = s.now(0)): LoadBalancerMember {
  const pool = s.provider.pools.find((p) => p.id === a.pool_id);
  const m: LoadBalancerMember = {
    id: s.uuid3(),
    attachment_id: a.id,
    instance_id: i.instance_id,
    pool_id: a.pool_id,
    member_id: s.uuid3(),
    address: addressOf(s, i.instance_id, a.subnet_id),
    protocol_port: a.protocol_port,
    subnet_id: a.subnet_id ?? null,
    state: 'InService',
    drain_until: null,
    operating_status: operating !== undefined ? operating : pool?.healthmonitor_id ? 'ONLINE' : 'NO_MONITOR',
    created_at: at,
    updated_at: at,
  };
  s.lbMembers.push(m);
  pool?.members.push({ id: m.member_id! });
  return m;
}

/** admin_state_up=false: the member takes no new connections until the delay of its attachment ends. */
export function drain(s: Session, m: LoadBalancerMember, now: string) {
  if (m.state === 'Draining') return;
  const a = s.lbAttachments.get(m.attachment_id);
  Object.assign(m, { state: 'Draining', drain_until: isoPlus(now, a?.deregistration_delay ?? 300), updated_at: now });
}

/** Networks of the NICs of the version a group launches (the vNIC profiles of the version). */
export function nicWarnings(s: Session, g: Group, network: string | undefined): string[] {
  const v = resolveVersion(s, g.launch_template_id, g.launch_template_version ?? DEFAULT_VERSION);
  if (!v) return [];
  const names = [...new Set((v.vnic_profiles ?? []).map((p) => s.engine.vnicProfiles.get(p.vnic_profile_id)?.network).filter((x): x is string => !!x))];
  if (network && names.includes(network)) return [];
  return [
    `The VMs of launch template version ${v.version_number} have no NIC on network ${network} (NICs on: ${names.join(', ') || 'none'}): they cannot be registered in the pool unless they get one`,
  ];
}

/** Like lb_crud._change_desired: 409 at the bound. */
function changeDesired(s: Session, g: Group, delta: number, refusal: string) {
  if (delta < 0 ? g.desired_capacity <= g.min_size : g.desired_capacity >= g.max_size) throw new HttpError(409, refusal);
  g.desired_capacity += delta;
  g.updated_at = s.now(0);
}

export const balancingHandlers: Record<string, Handler> = {
  // ---- load balancers of a group
  list_load_balancers: (s, r) => {
    group(s, r.params.group_id);
    const mine = [...s.lbAttachments.values()].filter((a) => a.autoscaling_group_id === r.params.group_id);
    return ok(mine.map((a) => attachmentOut(s, a)));
  },
  attach_load_balancer: (s, r) => {
    const g = group(s, r.params.group_id);
    if (g.marked_for_deletion) throw new HttpError(409, 'The group is being deleted');
    if (!s.providerConfigured) throw new HttpError(502, 'The load balancers are not configured: see [LOAD_BALANCING]');
    const b = r.body;
    const pool = s.provider.pools.find((p) => p.id === b.pool_id);
    if (!pool) throw new HttpError(422, `Pool ${b.pool_id} does not exist at ovirt-provider-ovn`);
    const loadbalancerId = pool.loadbalancers[0]?.id ?? null;
    let subnetId: string | null = b.subnet_id ?? null;
    if (!subnetId && loadbalancerId) subnetId = s.provider.loadbalancers.find((x) => x.id === loadbalancerId)?.vip_subnet_id ?? null;
    const warnings: string[] = [];
    if (subnetId) {
      const subnet = s.provider.subnets.find((x) => x.id === subnetId);
      if (!subnet) throw new HttpError(422, `Subnet ${subnetId} does not exist at ovirt-provider-ovn`);
      warnings.push(...nicWarnings(s, g, s.provider.networks.find((x) => x.id === subnet.network_id)?.name));
    } else {
      warnings.push('Neither the request nor the load balancer names a subnet: members get the first address of the VM');
    }
    if (g.health_check_type === 'lb' && !pool.healthmonitor_id) warnings.push('The pool has no health monitor: the lb health check of the group only sees the VMs');
    const operator = s.provider.loadbalancers.find((x) => x.id === loadbalancerId)?.operator;
    if (operator) throw new HttpError(403, `Load balancer ${s.provider.loadbalancers.find((x) => x.id === loadbalancerId)!.name} is managed by ${operator.name}: only its user may attach groups to its pools`, 'managed');
    const taken = [...s.lbAttachments.values()].some((a) => a.autoscaling_group_id === g.id && a.pool_id === pool.id && a.protocol_port === b.protocol_port);
    if (taken) throw new HttpError(409, `The group uses port ${b.protocol_port} of pool ${pool.id} already`);
    const at = s.now();
    const a: AttachmentRec = {
      id: s.uuid3(),
      autoscaling_group_id: g.id,
      pool_id: pool.id,
      loadbalancer_id: loadbalancerId,
      protocol_port: b.protocol_port,
      subnet_id: subnetId,
      deregistration_delay: b.deregistration_delay ?? 300,
      state: 'Added',
      created_at: at,
      updated_at: at,
    };
    s.lbAttachments.set(a.id, a);
    // what the controller does on its next cycle
    for (const i of s.instances.values()) if (i.autoscaling_group_id === g.id && registered(i)) addMember(s, a, i, undefined, at);
    return ok(attachmentOut(s, a, warnings), 201);
  },
  update_load_balancer_attachment: (s, r) => {
    const a = attachment(s, r.params.attachment_id);
    refuseOwn(a);
    if (a.state === 'Removing') throw new HttpError(409, 'The pool is being removed from the group');
    Object.assign(a, { deregistration_delay: r.body.deregistration_delay, updated_at: s.now() });
    return ok(attachmentOut(s, a));
  },
  detach_load_balancer: (s, r) => {
    const a = attachment(s, r.params.attachment_id);
    refuseOwn(a);
    const now = s.now();
    Object.assign(a, { state: 'Removing', updated_at: now });
    for (const m of s.lbMembers) if (m.attachment_id === a.id) drain(s, m, now);
    return ok(attachmentOut(s, a), 202);
  },
  list_load_balancer_members: (s, r) => {
    attachment(s, r.params.attachment_id);
    return ok(s.lbMembers.filter((m) => m.attachment_id === r.params.attachment_id));
  },

  // ---- instances
  set_instance_health: (s, r) => {
    const i = instance(s, r.params.vm_id);
    if (!i.autoscaling_group_id) throw new HttpError(409, 'The instance is not in an autoscaling group');
    const now = s.now(0);
    if (r.body.health_status === 'Unhealthy') {
      if (!inService(i)) throw new HttpError(409, `Only an instance in service can be set unhealthy; this one is ${i.lifecycle_state}`);
      const g = s.groups.get(i.autoscaling_group_id);
      if ((r.body.should_respect_grace_period ?? true) && i.provisioned_at) {
        const until = isoPlus(i.provisioned_at, g?.health_check_grace_period ?? 0);
        if (now < until) throw new HttpError(409, `The instance is in the health check grace period of its group until ${until.replace('Z', '+00:00')}: set should_respect_grace_period to false`);
      }
      if (i.health_status !== 'Unhealthy') Object.assign(i, { health_status: 'Unhealthy', health_status_reason: 'Set via the API' });
    } else if (i.health_status === 'Unhealthy') {
      const replacing = [...s.instances.values()].some((x) => x.replacement_of === i.instance_id && x.status !== 'failed');
      if (!inService(i) || replacing) throw new HttpError(409, 'The replacement of the instance has started');
      Object.assign(i, { health_status: 'Healthy', health_status_reason: null });
    }
    i.updated_at = now;
    return ok(i);
  },
  enter_standby: (s, r) => {
    const i = instance(s, r.params.vm_id);
    if (!i.autoscaling_group_id) throw new HttpError(409, 'The instance is not in an autoscaling group');
    if (!inService(i)) throw new HttpError(409, `Only an instance in service can enter standby; this one is ${i.lifecycle_state}`);
    const g = group(s, i.autoscaling_group_id);
    const decrement = !!r.body.decrement_desired_capacity;
    if (decrement) changeDesired(s, g, -1, 'The group is at min_size: lower min_size to enter standby with decrement_desired_capacity');
    const now = s.now();
    const members = s.lbMembers.filter((m) => m.instance_id === i.instance_id);
    for (const m of members) drain(s, m, now);
    Object.assign(i, { status: 'standby', lifecycle_state: members.length ? 'EnteringStandby' : 'Standby', updated_at: now });
    addActivity(s, g, {
      activity: 'enter_standby',
      instance_id: i.instance_id,
      description: `Moving VM to standby: ${vmName(s, i)}`,
      cause: `Moved to standby via the API; ${decrement ? 'the desired capacity was lowered by one' : 'the group launches a replacement'}`,
      status: members.length ? 'InProgress' : 'Successful',
    }, now);
    return ok(i);
  },
  exit_standby: (s, r) => {
    const i = instance(s, r.params.vm_id);
    if (i.lifecycle_state !== 'Standby') throw new HttpError(409, `Only an instance in standby can leave it; this one is ${i.lifecycle_state}`);
    const g = group(s, i.autoscaling_group_id!);
    changeDesired(s, g, +1, 'The group is at max_size: raise max_size to return the instance to service');
    const now = s.now();
    Object.assign(i, { status: 'up', lifecycle_state: 'Pending', health_status: 'Healthy', health_status_reason: null, updated_at: now });
    addActivity(s, g, {
      activity: 'exit_standby',
      instance_id: i.instance_id,
      description: `Moving VM out of standby: ${vmName(s, i)}`,
      cause: 'Moved out of standby via the API; the desired capacity was raised by one',
      status: 'InProgress',
    }, now);
    return ok(i);
  },
};

/** Detach of an instance with members: they drain, the instance is Detaching until then. */
export function drainForDetach(s: Session, i: Instance, now: string): boolean {
  const members = s.lbMembers.filter((m) => m.instance_id === i.instance_id);
  for (const m of members) drain(s, m, now);
  return members.length > 0;
}

// ---------------------------------------------------------------------------
// The fake provider: Keystone v2.0 and the lists the BFF reads

/** POST /v2.0/tokens with token auth: the catalog points back at this mock. */
export function keystoneTokens(origin: string, token: string) {
  const endpoint = (type: string, name: string, url: string) => ({ type, name, endpoints_links: [], endpoints: [{ id: name, region: 'RegionOne', publicURL: url, internalURL: url, adminURL: url }] });
  return {
    access: {
      token: { id: token, expires: '2026-12-26T09:00:00Z' },
      user: { username: 'admin', roles_links: [], id: '', roles: [{ name: 'admin' }], name: 'admin' },
      serviceCatalog: [
        endpoint('network', 'neutron', `${origin}/provider/neutron`),
        endpoint('identity', 'keystone', `${origin}/provider/keystone/v2.0`),
        endpoint('load-balancer', 'octavia', `${origin}/provider/octavia`),
      ],
    },
  };
}
