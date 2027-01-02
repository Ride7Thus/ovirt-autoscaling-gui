// Managed objects as ovirt_autoscaling/db/operator_crud.py and api/app.py (only_operator,
// check_usable) handle them: a service that makes groups, launch templates and notification
// targets for itself gives an `operator`, and only its engine user may change or use them.
// The user of every session is the same one, never a service of the seed.
import type { Group, Operator } from '@asg-ui/shared';
import { HttpError, type Session } from './state';

const SESSION_USER = { user_id: '3c5f0a4e-7d1b-4c53-9a50-6f8d2b1c0e11', user_name: 'admin@internal-authz' };

interface Managed {
  name: string;
  operator?: Operator | null;
}

/** The operator of a request with the user who gives it; null: nobody manages the object. */
export function operatorOf(given: Partial<Operator> | null): Operator | null {
  return given ? { name: given.name!, url: given.url ?? null, webadmin_place: given.webadmin_place ?? null, ...SESSION_USER } : null;
}

/** The filter ?managed= of the lists; `of` gives what has the operator (the group of an instance). */
export function managedFilter<T>(query: Record<string, string>, of: (x: T) => Managed | undefined): (x: T) => boolean {
  if (query.managed === undefined) return () => true;
  const wanted = query.managed === 'true' || query.managed === '1';
  return (x) => !!of(x)?.operator === wanted;
}

function refuse(kind: string, x: Managed | undefined, may: string) {
  if (!x?.operator || x.operator.user_id === SESSION_USER.user_id) return;
  throw new HttpError(403, `${kind} ${x.name} is managed by ${x.operator.name}: only its user ${x.operator.user_name} may ${may}`, 'managed');
}

/** What a changing request is about, by the parameters of its path: a part of a group is as managed as its group. */
function onlyOperator(s: Session, p: Record<string, string>) {
  const change = 'change it';
  if (p.launch_template_id) return refuse('Launch template', s.launchTemplates.get(p.launch_template_id), change);
  if (p.target_id && !p.group_id) return refuse('Notification target', s.targets.get(p.target_id), change);
  const part: { autoscaling_group_id?: string | null } | undefined =
    s.policies.get(p.policy_id) ?? s.hooks.get(p.hook_id) ?? s.instances.get(p.vm_id) ?? s.lbAttachments.get(p.attachment_id) ?? s.instanceRefreshes.get(p.refresh_id);
  refuse('Group', s.groups.get(p.group_id ?? part?.autoscaling_group_id ?? ''), change);
}

/** A group of others may not launch with a managed launch template or send to a managed target; what it uses already may stay. */
function onlyUsable(s: Session, operationId: string, p: Record<string, string>, body: Record<string, any>) {
  const before: Group | undefined = operationId === 'update_group' ? s.groups.get(p.group_id) : undefined;
  const launchTemplate = operationId === 'start_instance_refresh' ? body.desired_configuration?.launch_template_id : body.launch_template_id;
  if (launchTemplate && launchTemplate !== before?.launch_template_id) refuse('Launch template', s.launchTemplates.get(launchTemplate), 'use it');
  const target = p.group_id && p.target_id ? p.target_id : body.notification_target_id;
  if (target && target !== s.hooks.get(p.hook_id)?.notification_target_id) refuse('Notification target', s.targets.get(target), 'use it');
}

/** Refuses a request of the user of the session that changes or uses what a service manages (403, code managed). */
export function authorize(s: Session, method: string, operationId: string, params: Record<string, string>, body: Record<string, any>) {
  if (method === 'GET') return;
  onlyOperator(s, params);
  if (method !== 'DELETE') onlyUsable(s, operationId, params, body);
}
