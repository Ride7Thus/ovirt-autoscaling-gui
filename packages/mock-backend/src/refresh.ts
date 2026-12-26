// Stage 10 of the API v2 as ovirt_autoscaling/api/app.py and db/refresh_crud.py
// handle it: instance refreshes of a group (start, list, get, cancel,
// rollback). There is no controller: a refresh started here stays Pending,
// a cancelled one in progress stays Cancelling and a rollback stays
// RollbackInProgress; the seed gives refreshes in the other states.
import type { Group, InstanceRefresh, RefreshStatus } from '@asg-ui/shared';
import type { Handler } from './autoscaling';
import { checkLaunch, DEFAULT_VERSION } from './launch';
import { HttpError, notFound, type Session } from './state';

const ok = (body: unknown, status = 200) => ({ status, body });

/** lifecycle.REFRESH_ACTIVE: a refresh that has not ended */
export const REFRESH_ACTIVE: readonly RefreshStatus[] = ['Pending', 'InProgress', 'Cancelling', 'RollbackInProgress'];
const DEFAULT_MIN_HEALTHY = 90;
const DEFAULT_MAX_HEALTHY = 100;

/** A 422 with a list, like FastAPI for a model_validator. */
const invalid = (loc: string[], msg: string) =>
  Object.assign(new HttpError(422, ''), { detail: [{ loc, msg: `Value error, ${msg}`, type: 'value_error' }] });

function group(s: Session, id: string): Group {
  const g = s.groups.get(id);
  if (!g) throw notFound('Group');
  return g;
}

function refresh(s: Session, id: string): InstanceRefresh {
  const r = s.instanceRefreshes.get(id);
  if (!r) throw notFound('Instance refresh');
  return r;
}

export function activeRefresh(s: Session, groupId: string): InstanceRefresh | undefined {
  return [...s.instanceRefreshes.values()].find((r) => r.autoscaling_group_id === groupId && REFRESH_ACTIVE.includes(r.status));
}

/** The instances the refresh did not replace are no longer scheduled to be (refresh_crud._clear_rebalance). */
function clearRebalance(s: Session, r: InstanceRefresh) {
  for (const id of s.refreshInstances.get(r.id) ?? []) {
    const inst = s.instances.get(id);
    if (inst) inst.rebalance_recommended_at = null;
  }
}

/** refresh_crud.finish_refresh with the API as the cause (a group being deleted). */
export function endRefresh(s: Session, r: InstanceRefresh, status: RefreshStatus, reason: string) {
  const now = s.now();
  Object.assign(r, { status, status_reason: reason, end_time: now, checkpoint_until: null, updated_at: now });
  clearRebalance(s, r);
}

/** The model_validator of the percentages (InstanceMaintenancePolicy). */
function healthyError(min: number, max: number): string | null {
  if (min === 100 && max === 100) return 'min_healthy_percentage and max_healthy_percentage cannot both be 100: nothing could be replaced';
  if (max - min > 100) return 'max_healthy_percentage may exceed min_healthy_percentage by at most 100';
  return null;
}

/** RefreshPreferences._check (the contract checks the ranges). */
function checkPreferences(p: Record<string, any>) {
  const loc = ['body', 'preferences'];
  if (p.min_healthy_percentage != null && p.max_healthy_percentage != null) {
    const msg = healthyError(p.min_healthy_percentage, p.max_healthy_percentage);
    if (msg) throw invalid(loc, msg);
  }
  const c = p.checkpoint_percentages as number[] | null | undefined;
  if (c != null) {
    if (!c.length) throw invalid(loc, 'checkpoint_percentages must not be empty');
    if (c.some((v) => v < 1 || v > 100) || c.some((v, i) => i > 0 && c[i - 1] >= v)) {
      throw invalid(loc, 'checkpoint_percentages must be ascending, within [1, 100]');
    }
    if (c[c.length - 1] !== 100) throw invalid(loc, 'The last of checkpoint_percentages must be 100');
  }
}

/** api.refresh_preferences: the defaults of the group resolved, 422 when the percentages do not go together. */
function resolvePreferences(g: Group, p: Record<string, any>): InstanceRefresh['preferences'] {
  const policy = g.instance_maintenance_policy;
  const min = p.min_healthy_percentage ?? policy?.min_healthy_percentage ?? DEFAULT_MIN_HEALTHY;
  const max = p.max_healthy_percentage ?? policy?.max_healthy_percentage ?? DEFAULT_MAX_HEALTHY;
  const msg = healthyError(min, max);
  if (msg) throw new HttpError(422, `Value error, ${msg}`);
  return {
    min_healthy_percentage: min,
    max_healthy_percentage: max,
    instance_warmup: p.instance_warmup ?? g.health_check_grace_period ?? 300,
    skip_matching: p.skip_matching ?? false,
    checkpoint_percentages: p.checkpoint_percentages ?? null,
    checkpoint_delay: p.checkpoint_delay ?? 3600,
    auto_rollback: p.auto_rollback ?? false,
    scale_in_protected_instances: p.scale_in_protected_instances ?? 'Ignore',
  };
}

export const refreshHandlers: Record<string, Handler> = {
  start_instance_refresh: (s, r) => {
    const g = group(s, r.params.group_id);
    const prefs = (r.body.preferences ?? {}) as Record<string, any>;
    checkPreferences(prefs);
    const desired = r.body.desired_configuration as { launch_template_id: string; launch_template_version?: string } | null | undefined;
    if (prefs.auto_rollback && !desired) throw invalid(['body'], 'auto_rollback needs desired_configuration: there is nothing to roll back to');
    const version = desired ? (desired.launch_template_version ?? DEFAULT_VERSION) : null;
    if (desired) checkLaunch(s, desired.launch_template_id, version!, g.naming_template);
    const preferences = resolvePreferences(g, prefs);
    if (g.marked_for_deletion) throw new HttpError(409, 'The group is being deleted');
    if (activeRefresh(s, g.id)) throw new HttpError(409, 'The group has an instance refresh that has not ended: cancel it first');
    const now = s.now();
    const row: InstanceRefresh = {
      id: s.uuid4(),
      autoscaling_group_id: g.id,
      status: 'Pending',
      status_reason: null,
      start_time: null,
      end_time: null,
      percentage_complete: 0,
      instances_to_update: 0,
      checkpoint_until: null,
      desired_configuration: desired ? { launch_template_id: desired.launch_template_id, launch_template_version: version! } : null,
      rollback_configuration: desired
        ? { launch_template_id: g.launch_template_id, launch_template_version: g.launch_template_version ?? DEFAULT_VERSION }
        : null,
      preferences,
      created_at: now,
      updated_at: now,
    };
    if (desired) Object.assign(g, { launch_template_id: desired.launch_template_id, launch_template_version: version, updated_at: now });
    s.instanceRefreshes.set(row.id, row);
    return ok(row, 201);
  },
  // the newest first, at most 50 (refresh_crud.list_refreshes)
  list_instance_refreshes: (s, r) => {
    group(s, r.params.group_id);
    const rows = [...s.instanceRefreshes.values()].filter((x) => x.autoscaling_group_id === r.params.group_id);
    rows.sort((a, b) => b.created_at.localeCompare(a.created_at) || Number(!b.end_time) - Number(!a.end_time) || (b.end_time ?? '').localeCompare(a.end_time ?? '') || a.id.localeCompare(b.id));
    return ok(rows.slice(0, 50));
  },
  get_instance_refresh: (s, r) => ok(refresh(s, r.params.refresh_id)),
  cancel_instance_refresh: (s, r) => {
    const row = refresh(s, r.params.refresh_id);
    if (row.status === 'Pending') {
      endRefresh(s, row, 'Cancelled', 'Cancelled via the API before it started');
    } else if (row.status === 'InProgress') {
      Object.assign(row, {
        status: 'Cancelling',
        status_reason: 'Cancelled via the API: waiting for the replacements in progress',
        checkpoint_until: null,
        updated_at: s.now(),
      });
    } else {
      throw new HttpError(409, `Only a refresh that is Pending or InProgress can be cancelled; this one is ${row.status}`);
    }
    return ok(row);
  },
  rollback_instance_refresh: (s, r) => {
    const row = refresh(s, r.params.refresh_id);
    if (row.status !== 'Pending' && row.status !== 'InProgress') {
      throw new HttpError(409, `Only a refresh that is Pending or InProgress can be rolled back; this one is ${row.status}`);
    }
    const back = row.rollback_configuration;
    if (!back) throw new HttpError(409, 'The refresh has no desired configuration: there is nothing to roll back to');
    const now = s.now();
    const g = s.groups.get(row.autoscaling_group_id);
    if (g) Object.assign(g, { launch_template_id: back.launch_template_id, launch_template_version: back.launch_template_version, updated_at: now });
    clearRebalance(s, row);
    s.refreshInstances.delete(row.id);
    Object.assign(row, {
      status: 'RollbackInProgress',
      status_reason: 'Rollback requested via the API',
      instances_to_update: 0,
      percentage_complete: 0,
      checkpoint_until: null,
      updated_at: now,
    });
    return ok(row);
  },
};
