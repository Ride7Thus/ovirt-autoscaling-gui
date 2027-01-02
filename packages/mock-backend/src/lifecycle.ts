// Stage 8 of the API v2 as ovirt_autoscaling/api/app.py and db/lifecycle_crud.py
// handle it: lifecycle hooks and their actions, notification targets (secrets
// are write-only), group notifications, scaling activities, detach and
// scale-in protection. There is no controller: an instance whose actions are
// all completed moves on at once (Pending:Wait -> InService, a launch
// abandoned or Terminating:Wait -> Terminating:Proceed). "Sent" messages are
// recorded in Session.sent; a test notification to a host with "unreachable"
// in its name fails like a refused connection.
import type { Activity, Group, Instance, InstanceMetadata, LifecycleAction, LifecycleHook, NotificationTarget, Transition } from '@asg-ui/shared';
import type { Handler } from './autoscaling';
import { drainForDetach } from './balancing';
import { managedFilter } from './managed';
import { HttpError, notFound, type Session } from './state';

const ok = (body: unknown, status = 200) => ({ status, body });

export const LAUNCHING: Transition = 'autoscaling:EC2_INSTANCE_LAUNCHING';
export const TERMINATING: Transition = 'autoscaling:EC2_INSTANCE_TERMINATING';
const TEST_NOTIFICATION = 'autoscaling:TEST_NOTIFICATION';

const isoPlus = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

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

function hook(s: Session, id: string): LifecycleHook {
  const h = s.hooks.get(id);
  if (!h) throw notFound('Lifecycle hook');
  return h;
}

function target(s: Session, id: string): NotificationTarget {
  const t = s.targets.get(id);
  if (!t) throw notFound('Notification target');
  return t;
}

const publicAction = ({ token: _t, ...a }: LifecycleAction & { token: string }): LifecycleAction => a;

// ---------------------------------------------------------------------------
// Targets

function targetUsers(s: Session, id: string): string[] {
  const hooks = [...s.hooks.values()]
    .filter((h) => h.notification_target_id === id)
    .map((h) => `lifecycle hook ${s.groups.get(h.autoscaling_group_id)?.name}/${h.name}`)
    .sort();
  const groups = [...s.groupNotifications.values()]
    .filter((n) => n.notification_target_id === id)
    .map((n) => `notifications of ${s.groups.get(n.autoscaling_group_id)?.name}`)
    .sort();
  return [...hooks, ...groups];
}

function targetOut(s: Session, t: NotificationTarget): NotificationTarget {
  return { ...t, secret_set: s.secrets.has(t.id), used_by: targetUsers(s, t.id) };
}

function checkTarget(v: Partial<NotificationTarget>) {
  const url = v.url ?? '';
  const scheme = url.includes('://') ? url.split('://')[0] : '';
  if ((v.type === 'webhook' || v.type === 'sqs') && scheme !== 'http' && scheme !== 'https') throw new HttpError(422, `A ${v.type} target needs an http(s) url`);
  if ((v.type === 'sns' || v.type === 'sqs') && !v.region) throw new HttpError(422, `A ${v.type} target needs a region`);
  if (v.type === 'sns' && !v.topic_arn) throw new HttpError(422, 'An sns target needs topic_arn');
  if (v.type === 'amqp') {
    if (scheme !== 'amqp' && scheme !== 'amqps') throw new HttpError(422, 'An amqp target needs an amqp:// or amqps:// url');
    if (/^amqps?:\/\/[^/@]*:[^/@]*@/.test(url)) throw new HttpError(422, 'Give the AMQP password as secret, not in the url');
  }
}

const TARGET_FIELDS = ['url', 'topic_arn', 'region', 'endpoint_url', 'access_key_id', 'exchange', 'routing_key', 'ca_file'] as const;

export function addTarget(s: Session, body: Record<string, any>): NotificationTarget {
  if ([...s.targets.values()].some((t) => t.name === body.name)) throw new HttpError(409, `A notification target named ${body.name} exists`);
  checkTarget(body);
  const at = s.now();
  const t: NotificationTarget = {
    name: body.name,
    type: body.type,
    ...Object.fromEntries(TARGET_FIELDS.map((k) => [k, body[k] ?? null])),
    verify_tls: body.verify_tls ?? true,
    operator: body.operator ?? null,
    id: s.uuid2(),
    secret_set: false,
    used_by: [],
    created_at: at,
    updated_at: at,
  };
  s.targets.set(t.id, t);
  if (body.secret) s.secrets.set(t.id, body.secret);
  return t;
}

/** Delivery of one message: a host with "unreachable" refuses it. */
function deliver(s: Session, t: NotificationTarget, event: string): string | null {
  const where = `${t.url ?? ''} ${t.endpoint_url ?? ''} ${t.topic_arn ?? ''}`;
  if (where.includes('unreachable')) return t.type === 'amqp' ? 'Connection refused: rabbit.unreachable.example:5672' : 'Cannot connect to host';
  s.sent.push([t.name, event]);
  return null;
}

// ---------------------------------------------------------------------------
// Activities, actions

export function addActivity(s: Session, g: Group, a: Pick<Activity, 'activity' | 'description' | 'status'> & Partial<Activity>, at = s.now()): Activity {
  const full: Activity = {
    id: s.uuid2(),
    autoscaling_group_id: g.id,
    instance_id: null,
    cause: null,
    status_message: null,
    started_at: at,
    ended_at: a.status === 'InProgress' ? null : isoPlus(at, 95),
    ...a,
  };
  s.activities.push(full);
  return full;
}

export function startAction(s: Session, h: LifecycleHook, i: Instance, at = s.now()) {
  const token = `${s.uuid2().replace(/-/g, '')}`;
  const heartbeat = h.heartbeat_timeout ?? 3600;
  s.actions.push({
    token,
    lifecycle_hook_id: h.id,
    lifecycle_hook_name: h.name,
    instance_id: i.instance_id,
    autoscaling_group_id: h.autoscaling_group_id,
    transition: h.transition,
    started_at: at,
    expires_at: isoPlus(at, heartbeat),
    global_timeout_at: isoPlus(at, Math.min(100 * heartbeat, 48 * 3600)),
    result: null,
    completed_at: null,
    completed_by: null,
    notified_at: h.notification_target_id ? isoPlus(at, 1) : null,
  });
}

const open = (s: Session, vmId: string) => s.actions.filter((a) => a.instance_id === vmId && !a.result);

// ---------------------------------------------------------------------------
// Metadata of an instance (ovirt_autoscaling/metadata.py): the paths of the AWS
// instance metadata. The mock has no instance tokens and no cloud-init part.

const API_URL = 'https://engine.example.com/ovirt-autoscaling-api';

type TargetState = InstanceMetadata['autoscaling']['target-lifecycle-state'];

function targetState(i: Instance): TargetState {
  const state = i.lifecycle_state ?? '';
  if (state === 'EnteringStandby' || state === 'Standby') return 'Standby';
  if (state === 'Detaching') return 'Detached';
  if (i.status === 'terminating' || i.status === 'failed' || state === 'InService:TerminationNotice' || state.startsWith('Terminating')) return 'Terminated';
  return 'InService';
}

function instanceMetadata(s: Session, i: Instance): InstanceMetadata {
  const g = group(s, i.autoscaling_group_id ?? '');
  const version = i.launch_template_id && i.launch_template_version != null ? s.launchVersions.get(i.launch_template_id)?.get(i.launch_template_version) : undefined;
  const target = targetState(i);
  const tree: InstanceMetadata = {
    autoscaling: { 'group-name': g.name, 'target-lifecycle-state': target },
    tags: { ...(version?.tags ?? {}), ...(g.tags ?? {}), 'aws:autoscaling:groupName': g.name },
    lifecycle: {
      'api-url': API_URL,
      'vm-id': i.instance_id,
      'complete-url': `${API_URL}/v2/instances/${i.instance_id}/complete-lifecycle-action`,
      actions: open(s, i.instance_id).map((a) => ({
        // the service gives the id of the action row; the mock has none
        id: `${a.instance_id}:${a.lifecycle_hook_name}:${a.started_at}`,
        'lifecycle-hook-name': a.lifecycle_hook_name,
        'lifecycle-transition': a.transition,
        'expires-at': a.expires_at,
        'for-instance': !(a.lifecycle_hook_id && s.hooks.get(a.lifecycle_hook_id)?.notification_target_id),
      })),
    },
  };
  if (target === 'Terminated' && i.termination_time) {
    tree.spot = { 'instance-action': { action: 'terminate', time: i.termination_time }, 'termination-time': i.termination_time };
  }
  if (i.rebalance_recommended_at) tree.events = { recommendations: { rebalance: { noticeTime: i.rebalance_recommended_at } } };
  return tree;
}

/** The instance moves on once no action of its transition is open (what the controller does). */
function afterActions(s: Session, vmId: string) {
  const i = s.instances.get(vmId);
  if (!i || open(s, vmId).length) return;
  const mine = s.actions.filter((a) => a.instance_id === vmId);
  if (i.lifecycle_state === 'Pending:Wait') {
    const abandoned = mine.some((a) => a.transition === LAUNCHING && a.result === 'ABANDON');
    if (abandoned) {
      Object.assign(i, { status: 'terminating', lifecycle_state: 'Terminating:Proceed', termination_requested: 'immediate' });
    } else {
      Object.assign(i, { status: 'up', provisioned: true, lifecycle_state: 'InService', provisioned_at: s.now() });
    }
    i.updated_at = s.now(0);
  } else if (i.lifecycle_state === 'Terminating:Wait') {
    i.lifecycle_state = 'Terminating:Proceed';
    i.updated_at = s.now(0);
  }
}

function complete(s: Session, a: LifecycleAction & { token: string }, result: string, by: string) {
  if (a.result) throw new HttpError(409, `The lifecycle action was completed (${a.result}, ${a.completed_by})`);
  Object.assign(a, { result, completed_at: s.now(), completed_by: by });
  // ABANDON of a terminating action skips the other hooks of the transition
  if (result === 'ABANDON') for (const o of open(s, a.instance_id)) Object.assign(o, { result: 'ABANDON', completed_at: a.completed_at, completed_by: by });
  afterActions(s, a.instance_id);
}

/** Open actions of an instance leaving at once (DELETE ?force, a launch failed): abandoned. */
export function abandonActions(s: Session, vmId: string) {
  for (const a of open(s, vmId)) Object.assign(a, { result: 'ABANDON', completed_at: s.now(0), completed_by: 'terminated' });
}

/** The heartbeat timeout starts again, never past the global timeout */
function heartbeat(s: Session, a: LifecycleAction & { token: string }) {
  if (a.result) throw new HttpError(409, `The lifecycle action was completed (${a.result}, ${a.completed_by})`);
  const h = a.lifecycle_hook_id ? s.hooks.get(a.lifecycle_hook_id) : undefined;
  const next = isoPlus(s.now(), h?.heartbeat_timeout ?? 3600);
  a.expires_at = next < a.global_timeout_at ? next : a.global_timeout_at;
  return a;
}

function byToken(s: Session, token: string) {
  const a = s.actions.find((x) => x.token === token);
  if (!a) throw new HttpError(404, 'No such lifecycle action');
  return a;
}

// ---------------------------------------------------------------------------

export const lifecycleHandlers: Record<string, Handler> = {
  // ---- instances
  set_instance_protection: (s, r) => {
    const i = instance(s, r.params.vm_id);
    i.protected_from_scale_in = !!r.body.protected_from_scale_in;
    i.updated_at = s.now();
    return ok(i);
  },
  detach_instance: (s, r) => {
    const i = instance(s, r.params.vm_id);
    if (!i.autoscaling_group_id) throw new HttpError(409, 'The instance is not in an autoscaling group');
    if (i.status === 'failed' || i.lifecycle_state !== 'InService') {
      throw new HttpError(409, `Only an instance in service can be detached; this one is ${i.status === 'failed' ? 'failed' : i.lifecycle_state}`);
    }
    const g = group(s, i.autoscaling_group_id);
    if (r.body.decrement_desired_capacity) {
      if (g.desired_capacity <= g.min_size) throw new HttpError(409, 'The group is at min_size: lower min_size to detach with decrement_desired_capacity');
      g.desired_capacity -= 1;
      g.updated_at = s.now();
    }
    const vmName = s.vms.get(i.instance_id)?.name ?? i.instance_id;
    const now = s.now();
    // members in load balancer pools drain first: Detaching until the controller deletes them
    const draining = drainForDetach(s, i, now);
    addActivity(s, g, {
      activity: 'detach',
      instance_id: i.instance_id,
      description: `Detaching VM: ${vmName}`,
      cause: r.body.decrement_desired_capacity ? 'Detached via the API; the desired capacity was lowered' : 'Detached via the API; the group launches a replacement',
      status: draining ? 'InProgress' : 'Successful',
    }, now);
    if (draining) Object.assign(i, { status: 'detaching', lifecycle_state: 'Detaching', updated_at: now });
    else s.instances.delete(i.instance_id);
    return ok(i);
  },
  list_instance_lifecycle_actions: (s, r) => {
    instance(s, r.params.vm_id);
    return ok(s.actions.filter((a) => a.instance_id === r.params.vm_id).map(publicAction));
  },
  get_instance_metadata: (s, r) => ok(instanceMetadata(s, instance(s, r.params.vm_id))),
  complete_instance_lifecycle_action: (s, r) => {
    instance(s, r.params.vm_id);
    const name = r.body.lifecycle_hook_name as string | undefined;
    const waiting = open(s, r.params.vm_id).filter((a) => !name || a.lifecycle_hook_name === name);
    if (!waiting.length) throw new HttpError(404, `The instance has no open lifecycle action${name ? ` of hook ${name}` : ''}`);
    if (waiting.length > 1) throw new HttpError(409, 'The instance waits for several lifecycle hooks: name the hook');
    complete(s, waiting[0], r.body.result, 'api');
    return ok(publicAction(waiting[0]));
  },
  complete_lifecycle_action: (s, r) => {
    const a = byToken(s, r.params.token);
    complete(s, a, r.body.result, 'api');
    return ok(publicAction(a));
  },
  record_lifecycle_action_heartbeat: (s, r) => ok(publicAction(heartbeat(s, byToken(s, r.params.token)))),
  record_instance_lifecycle_action_heartbeat: (s, r) => {
    instance(s, r.params.vm_id);
    const name = r.body.lifecycle_hook_name as string | undefined;
    const waiting = open(s, r.params.vm_id).filter((a) => !name || a.lifecycle_hook_name === name);
    if (!waiting.length) throw new HttpError(404, `The instance has no open lifecycle action${name ? ` of hook ${name}` : ''}`);
    if (waiting.length > 1) throw new HttpError(409, 'The instance waits for several lifecycle hooks: name the hook');
    return ok(publicAction(heartbeat(s, waiting[0])));
  },

  // ---- lifecycle hooks
  list_lifecycle_hooks: (s, r) => {
    group(s, r.params.group_id);
    return ok([...s.hooks.values()].filter((h) => h.autoscaling_group_id === r.params.group_id));
  },
  create_lifecycle_hook: (s, r) => {
    const g = group(s, r.params.group_id);
    const b = r.body;
    if ([...s.hooks.values()].some((h) => h.autoscaling_group_id === g.id && h.name === b.name)) throw new HttpError(409, `The group has a lifecycle hook named ${b.name}`);
    if (b.notification_target_id && !s.targets.has(b.notification_target_id)) throw new HttpError(422, `Notification target ${b.notification_target_id} does not exist`);
    const at = s.now();
    const h: LifecycleHook = {
      name: b.name,
      transition: b.transition,
      default_result: b.default_result ?? 'ABANDON',
      heartbeat_timeout: b.heartbeat_timeout ?? 3600,
      notification_target_id: b.notification_target_id ?? null,
      notification_metadata: b.notification_metadata ?? null,
      id: s.uuid2(),
      autoscaling_group_id: g.id,
      created_at: at,
      updated_at: at,
    };
    s.hooks.set(h.id, h);
    if (h.notification_target_id) deliver(s, s.targets.get(h.notification_target_id)!, TEST_NOTIFICATION);
    return ok(h, 201);
  },
  get_lifecycle_hook: (s, r) => ok(hook(s, r.params.hook_id)),
  update_lifecycle_hook: (s, r) => {
    const h = hook(s, r.params.hook_id);
    const b = r.body as Record<string, any>;
    if (b.name && b.name !== h.name && [...s.hooks.values()].some((x) => x.autoscaling_group_id === h.autoscaling_group_id && x.name === b.name)) {
      throw new HttpError(409, `The group has a lifecycle hook named ${b.name}`);
    }
    if (b.notification_target_id && !s.targets.has(b.notification_target_id)) throw new HttpError(422, `Notification target ${b.notification_target_id} does not exist`);
    // the fields given change; null clears the target and the metadata, leaves the others
    for (const [k, v] of Object.entries(b)) {
      if (v !== null || k === 'notification_target_id' || k === 'notification_metadata') (h as Record<string, unknown>)[k] = v;
    }
    h.updated_at = s.now();
    return ok(h);
  },
  delete_lifecycle_hook: (s, r) => {
    const h = hook(s, r.params.hook_id);
    for (const a of s.actions.filter((x) => x.lifecycle_hook_id === h.id)) {
      if (!a.result) Object.assign(a, { result: a.transition === LAUNCHING ? 'ABANDON' : 'CONTINUE', completed_at: s.now(0), completed_by: 'hook deleted' });
      a.lifecycle_hook_id = null;
      afterActions(s, a.instance_id);
    }
    s.hooks.delete(h.id);
    return { status: 204 };
  },

  // ---- notification targets
  list_notification_targets: (s, r) => ok([...s.targets.values()].filter(managedFilter(r.query, (t) => t)).map((t) => targetOut(s, t))),
  create_notification_target: (s, r) => ok(targetOut(s, addTarget(s, r.body)), 201),
  get_notification_target: (s, r) => ok(targetOut(s, target(s, r.params.target_id))),
  update_notification_target: (s, r) => {
    const t = target(s, r.params.target_id);
    const b = r.body as Record<string, any>;
    if (b.name && b.name !== t.name && [...s.targets.values()].some((x) => x.name === b.name)) throw new HttpError(409, `A notification target named ${b.name} exists`);
    const { secret, ...fields } = b;
    const next = { ...t, ...Object.fromEntries(Object.entries(fields).filter(([k, v]) => v !== null || k === 'operator' || (TARGET_FIELDS as readonly string[]).includes(k))) };
    checkTarget(next);
    Object.assign(t, next, { updated_at: s.now() });
    if (secret === '') s.secrets.delete(t.id);
    else if (secret != null) s.secrets.set(t.id, secret);
    return ok(targetOut(s, t));
  },
  delete_notification_target: (s, r) => {
    target(s, r.params.target_id);
    const users = targetUsers(s, r.params.target_id);
    if (users.length) throw new HttpError(409, `The notification target is used by: ${users.join(', ')}`);
    s.targets.delete(r.params.target_id);
    s.secrets.delete(r.params.target_id);
    return { status: 204 };
  },
  test_notification_target: (s, r) => {
    const error = deliver(s, target(s, r.params.target_id), TEST_NOTIFICATION);
    return ok({ delivered: !error, error });
  },

  // ---- group notifications
  list_group_notifications: (s, r) => {
    group(s, r.params.group_id);
    return ok([...s.groupNotifications.values()].filter((n) => n.autoscaling_group_id === r.params.group_id));
  },
  put_group_notification: (s, r) => {
    const g = group(s, r.params.group_id);
    const t = target(s, r.params.target_id);
    const key = `${g.id}/${t.id}`;
    const at = s.now();
    const events = [...new Set(r.body.events as string[])].sort() as typeof r.body.events;
    const before = s.groupNotifications.get(key);
    const n = { autoscaling_group_id: g.id, notification_target_id: t.id, events, created_at: before?.created_at ?? at, updated_at: at };
    s.groupNotifications.set(key, n);
    deliver(s, t, TEST_NOTIFICATION);
    return ok(n);
  },
  delete_group_notification: (s, r) => {
    group(s, r.params.group_id);
    if (!s.groupNotifications.delete(`${r.params.group_id}/${r.params.target_id}`)) throw notFound('Notification');
    return { status: 204 };
  },

  // ---- activities
  list_activities: (s, r) => {
    group(s, r.params.group_id);
    return ok(newest(s.activities.filter((a) => a.autoscaling_group_id === r.params.group_id), r.query.limit));
  },
  // the activities of a deleted group are deleted with it
  list_all_activities: (s, r) => ok(newest(s.activities.filter((a) => s.groups.has(a.autoscaling_group_id)), r.query.limit)),
};

function newest(activities: Activity[], limit: unknown): Activity[] {
  const n = Number(limit ?? 100);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new HttpError(422, 'limit must be within 1..1000');
  return activities.sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : 0)).slice(0, n);
}
