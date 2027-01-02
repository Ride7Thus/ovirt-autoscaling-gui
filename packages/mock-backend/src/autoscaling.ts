// The API v2 of ovirt-autoscaling, as its handlers (ovirt_autoscaling/api/app.py)
// and crud behave. Requests are already validated against the contract (a
// request outside the schema gets 422 with a list, like FastAPI); the
// handlers add the checks the backend makes in code (422 with a message,
// 404, 409). There is no controller: desired_capacity changes, instances do
// not follow.
import type { ClusterProfile, Group, GroupAffinity, GroupLoadBalancer, Instance, Policy, ProcessName } from '@asg-ui/shared';
import { affinityHandlers, affinitySetting, checkAffinity, reconcileAffinity } from './affinity';
import { balancingHandlers } from './balancing';
import { balancerSetting, checkBalancer, checkChange, groupBalancerHandlers, reconcileBalancer } from './groupBalancers';
import { checkLaunch, DEFAULT_VERSION, launchHandlers } from './launch';
import { abandonActions, addActivity, lifecycleHandlers } from './lifecycle';
import { managedFilter } from './managed';
import { checkNetworks, networkHandlers, reconcileNetworks } from './networks';
import { activeRefresh, endRefresh, refreshHandlers } from './refresh';
import { HttpError, notFound, type Session } from './state';

export interface Req {
  params: Record<string, string>;
  query: Record<string, string>;
  body: any;
}
export type Handler = (s: Session, r: Req) => { status: number; body?: unknown };

const ok = (body: unknown, status = 200) => ({ status, body });

function group(s: Session, id: string): Group {
  const g = s.groups.get(id);
  if (!g) throw notFound('Group');
  return g;
}

function checkProfile(s: Session, id: string) {
  if (!s.profiles.has(id)) throw new HttpError(422, `Cluster profile ${id} does not exist`);
}

/** pydantic model_validator of the group models: a 422 with a list, like FastAPI */
function checkMinMax(min: number | null | undefined, max: number | null | undefined) {
  if (min != null && max != null && min > max) {
    throw Object.assign(new HttpError(422, ''), {
      detail: [{ loc: ['body'], msg: `Value error, min_size (${min}) must not exceed max_size (${max})`, type: 'value_error' }],
    });
  }
}

/** Group names are unique (also against a group being deleted), as the database constraint */
function checkGroupName(s: Session, name: string, ownId?: string) {
  const other = [...s.groups.values()].find((g) => g.name === name && g.id !== ownId);
  if (other) {
    throw new HttpError(409, `An autoscaling group named ${name} exists${other.marked_for_deletion ? ' (being deleted)' : ''}`);
  }
}

function checkPolicyWindow(s: Session, _metric: string, period: number) {
  if (period < s.minEvaluationPeriod) {
    throw new HttpError(422, `evaluation_period must be at least ${s.minEvaluationPeriod} minutes with the ${s.metricsSource} metrics source`);
  }
}

/** termination_notice_seconds: 0 (no warning) or 60..3600 (the contract checks 0..3600) */
function checkNotice(seconds: unknown) {
  if (typeof seconds === 'number' && seconds > 0 && seconds < 60) {
    throw Object.assign(new HttpError(422, ''), {
      detail: [{ loc: ['body'], msg: 'Value error, termination_notice_seconds must be 0 (no warning) or within 60..3600', type: 'value_error' }],
    });
  }
}

/** The model_validator of InstanceMaintenancePolicy (the contract checks the ranges). */
function checkMaintenance(p: { min_healthy_percentage: number; max_healthy_percentage: number } | null | undefined) {
  if (!p) return;
  const msg =
    p.min_healthy_percentage === 100 && p.max_healthy_percentage === 100
      ? 'min_healthy_percentage and max_healthy_percentage cannot both be 100: nothing could be replaced'
      : p.max_healthy_percentage - p.min_healthy_percentage > 100
        ? 'max_healthy_percentage may exceed min_healthy_percentage by at most 100'
        : null;
  if (msg) throw Object.assign(new HttpError(422, ''), { detail: [{ loc: ['body', 'instance_maintenance_policy'], msg: `Value error, ${msg}`, type: 'value_error' }] });
}

const PROCESSES: ProcessName[] = ['HealthCheck', 'ReplaceUnhealthy'];
/** The processes of suspend-processes and resume-processes: none given means all. */
const processes = (given: ProcessName[] | undefined) => (given?.length ? given : PROCESSES);

const MIN_INSTANCE_LIFETIME = 86400;
const MAX_INSTANCE_LIFETIME = 31536000;

/** schemas.check_instance_lifetime: 0 or null (no limit) or a day..a year (the contract checks 0..a year) */
function checkLifetime(seconds: unknown) {
  if (typeof seconds === 'number' && seconds > 0 && seconds < MIN_INSTANCE_LIFETIME) {
    throw Object.assign(new HttpError(422, ''), {
      detail: [{ loc: ['body'], msg: `Value error, max_instance_lifetime must be 0 (no limit) or within [${MIN_INSTANCE_LIFETIME}, ${MAX_INSTANCE_LIFETIME}]`, type: 'value_error' }],
    });
  }
}

const isTrue = (v: string | undefined) => v === 'true' || v === '1';
const isoPlus = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export interface AuthDeps {
  /** Creates a session for the user and returns its token, or null for a wrong password. */
  login(username: string, password: string): string | null;
}

export function asgHandlers(auth: AuthDeps): Record<string, Handler> {
  return {
    healthz: (s) => ok({ healthy: s.controller.healthy, leader: s.controller.leader }),
    metrics: () => ok('# HELP ovirt_autoscaling_up The service is up\novirt_autoscaling_up 1\n'),

    create_token: (s, r) => {
      const token = auth.login(r.body.username, r.body.password);
      if (!token) throw new HttpError(401, 'The engine SSO refused the user name or password');
      return ok({ token, expires_at: '2026-12-26T09:00:00Z' }, 201);
    },

    get_info: (s) =>
      ok({
        version: '2.1.0',
        metrics_source: s.metricsSource,
        min_evaluation_period: s.minEvaluationPeriod,
        auth_plugin: 'role',
        engine_user: s.engineUser,
        controller: { ...s.controller },
      }),

    // ---- groups
    list_groups: (s, r) => ok([...s.groups.values()].filter(managedFilter(r.query, (g) => g))),
    create_group: (s, r) => {
      const b = r.body;
      checkMinMax(b.min_size, b.max_size);
      checkNotice(b.termination_notice_seconds);
      checkMaintenance(b.instance_maintenance_policy);
      checkLifetime(b.max_instance_lifetime);
      const affinity = affinitySetting(b.affinity);
      const balancer = balancerSetting(b.load_balancer);
      const suspended = (b.suspended_processes ?? []) as { process: ProcessName; reason?: string | null }[];
      if (new Set(suspended.map((p) => p.process)).size < suspended.length) {
        throw Object.assign(new HttpError(422, ''), { detail: [{ loc: ['body', 'suspended_processes'], msg: 'Value error, each process only once', type: 'value_error' }] });
      }
      checkProfile(s, b.cluster_configuration_profile_id);
      const version = b.launch_template_version ?? DEFAULT_VERSION;
      checkLaunch(s, b.launch_template_id, version, b.naming_template);
      checkNetworks(s, b.network_interfaces, b.launch_template_id, version, b.name);
      const warnings = checkAffinity(s, affinity, b.launch_template_id, version, b.name, b.max_size);
      warnings.push(...checkBalancer(s, balancer, { ...b, launch_template_version: version }));
      checkGroupName(s, b.name);
      const at = s.now();
      const g: Group = {
        name: b.name,
        launch_template_id: b.launch_template_id,
        launch_template_version: version,
        cluster_configuration_profile_id: b.cluster_configuration_profile_id,
        min_size: b.min_size,
        max_size: b.max_size,
        desired_capacity: b.desired_capacity,
        naming_template: b.naming_template,
        scaling_mode: b.scaling_mode ?? 'metrics',
        tags: b.tags ?? {},
        soft_scale_down_enabled: b.soft_scale_down_enabled ?? true,
        termination_notice_seconds: b.termination_notice_seconds ?? 120,
        new_instances_protected_from_scale_in: b.new_instances_protected_from_scale_in ?? false,
        health_check_type: b.health_check_type ?? 'ovirt',
        health_check_grace_period: b.health_check_grace_period ?? 300,
        instance_maintenance_policy: b.instance_maintenance_policy ?? null,
        max_instance_lifetime: b.max_instance_lifetime || null,
        network_interfaces: b.network_interfaces ?? [],
        affinity,
        load_balancer: balancer,
        suspended_processes: suspended.map((p) => ({ process: p.process, reason: p.reason || null, suspended_at: at })),
        operator: b.operator ?? null,
        id: s.uuid(),
        marked_for_deletion: false,
        created_at: at,
        updated_at: at,
      };
      s.groups.set(g.id, g);
      reconcileNetworks(s, g);
      reconcileAffinity(s, g);
      reconcileBalancer(s, g);
      return ok({ ...g, warnings }, 201);
    },
    get_group: (s, r) => ok(group(s, r.params.group_id)),
    update_group: (s, r) => {
      const g = group(s, r.params.group_id);
      const b = r.body as Record<string, unknown>;
      checkMinMax(b.min_size as number | null, b.max_size as number | null);
      checkNotice(b.termination_notice_seconds);
      checkMaintenance(b.instance_maintenance_policy as Group['instance_maintenance_policy']);
      checkLifetime(b.max_instance_lifetime);
      // like the API: null leaves a field as it is, but removes the maintenance policy, the
      // maximum instance lifetime (0 too), the affinity, the load balancer and the operator
      const removable = ['instance_maintenance_policy', 'max_instance_lifetime', 'affinity', 'load_balancer', 'operator'];
      const data = Object.fromEntries(Object.entries(b).filter(([k, v]) => v !== null || removable.includes(k)));
      if ('affinity' in data) data.affinity = affinitySetting(data.affinity as GroupAffinity | null);
      if ('load_balancer' in data) {
        data.load_balancer = balancerSetting(data.load_balancer as Group['load_balancer']);
        checkChange(g.load_balancer, data.load_balancer as GroupLoadBalancer | null);
      }
      if ('max_instance_lifetime' in data) data.max_instance_lifetime = data.max_instance_lifetime || null;
      if (['launch_template_id', 'launch_template_version'].some((k) => k in data) && activeRefresh(s, g.id)) {
        throw new HttpError(409, 'The group has an instance refresh that has not ended: its launch template cannot change until it ends (cancel or roll it back)');
      }
      const min = (data.min_size as number | undefined) ?? g.min_size;
      const max = (data.max_size as number | undefined) ?? g.max_size;
      if (min > max) throw new HttpError(422, `min_size (${min}) must not exceed max_size (${max})`);
      if (data.cluster_configuration_profile_id) checkProfile(s, data.cluster_configuration_profile_id as string);
      if (['launch_template_id', 'launch_template_version', 'naming_template'].some((k) => k in data)) {
        checkLaunch(
          s,
          (data.launch_template_id as string | undefined) ?? g.launch_template_id,
          (data.launch_template_version as string | undefined) ?? g.launch_template_version ?? DEFAULT_VERSION,
          (data.naming_template as string | undefined) ?? g.naming_template,
        );
      }
      if (['network_interfaces', 'name', 'launch_template_id', 'launch_template_version'].some((k) => k in data)) {
        checkNetworks(
          s,
          (data.network_interfaces as Group['network_interfaces']) ?? g.network_interfaces,
          (data.launch_template_id as string | undefined) ?? g.launch_template_id,
          (data.launch_template_version as string | undefined) ?? g.launch_template_version ?? DEFAULT_VERSION,
          (data.name as string | undefined) ?? g.name,
          g.id,
        );
      }
      // also for the warnings of a new max_size
      const warnings = ['affinity', 'name', 'launch_template_id', 'launch_template_version', 'max_size'].some((k) => k in data)
        ? checkAffinity(
            s,
            'affinity' in data ? (data.affinity as GroupAffinity | null) : g.affinity,
            (data.launch_template_id as string | undefined) ?? g.launch_template_id,
            (data.launch_template_version as string | undefined) ?? g.launch_template_version ?? DEFAULT_VERSION,
            (data.name as string | undefined) ?? g.name,
            max,
            g.id,
          )
        : [];
      if ('load_balancer' in data) warnings.push(...checkBalancer(s, data.load_balancer as GroupLoadBalancer | null, { ...g, ...data } as Group));
      if (typeof data.name === 'string') checkGroupName(s, data.name, g.id);
      Object.assign(g, data, { updated_at: s.now() });
      reconcileNetworks(s, g);
      reconcileAffinity(s, g);
      reconcileBalancer(s, g);
      return ok({ ...g, warnings });
    },
    delete_group: (s, r) => {
      const g = group(s, r.params.group_id);
      g.marked_for_deletion = true;
      g.updated_at = s.now();
      // an instance refresh that has not ended is cancelled
      const active = activeRefresh(s, g.id);
      if (active) endRefresh(s, active, 'Cancelled', 'The group is being deleted');
      reconcileBalancer(s, g);
      return ok(g, 202);
    },
    set_desired_capacity: (s, r) => {
      const g = group(s, r.params.group_id);
      const desired = r.body.desired_capacity as number;
      if (g.marked_for_deletion) throw new HttpError(409, 'The group is being deleted');
      if (desired < g.min_size || desired > g.max_size) {
        throw new HttpError(422, `desired_capacity ${desired} is outside [min_size ${g.min_size}, max_size ${g.max_size}]`);
      }
      if (r.body.honor_cooldown && desired !== g.desired_capacity && s.cooldown.has(g.id)) {
        throw new HttpError(409, 'The group is in its scaling cooldown until 2026-12-25T10:05:00+00:00');
      }
      g.desired_capacity = desired;
      g.updated_at = s.now();
      return ok(g);
    },
    suspend_processes: (s, r) => {
      const g = group(s, r.params.group_id);
      if (g.marked_for_deletion) throw new HttpError(409, 'The group is being deleted');
      const wanted = processes(r.body.processes);
      const reason = (r.body.reason as string | null | undefined) || null;
      const at = s.now();
      const was = g.suspended_processes ?? [];
      g.suspended_processes = PROCESSES.flatMap((process) => {
        const p = was.find((x) => x.process === process);
        if (!wanted.includes(process)) return p ? [p] : [];
        return [{ process, reason: reason ?? p?.reason ?? null, suspended_at: p?.suspended_at ?? at }];
      });
      g.updated_at = at;
      return ok(g);
    },
    resume_processes: (s, r) => {
      const g = group(s, r.params.group_id);
      if (g.marked_for_deletion) throw new HttpError(409, 'The group is being deleted');
      const wanted = processes(r.body.processes);
      g.suspended_processes = (g.suspended_processes ?? []).filter((p) => !wanted.includes(p.process));
      g.updated_at = s.now();
      return ok(g);
    },
    list_group_instances: (s, r) => {
      group(s, r.params.group_id);
      return ok([...s.instances.values()].filter((i) => i.autoscaling_group_id === r.params.group_id));
    },

    // ---- policies
    list_policies: (s, r) => {
      group(s, r.params.group_id);
      return ok([...s.policies.values()].filter((p) => p.autoscaling_group_id === r.params.group_id));
    },
    create_policy: (s, r) => {
      group(s, r.params.group_id);
      checkPolicyWindow(s, r.body.metric_name, r.body.evaluation_period);
      const at = s.now();
      const p: Policy = { ...r.body, id: s.uuid(), autoscaling_group_id: r.params.group_id, created_at: at, updated_at: at };
      s.policies.set(p.id, p);
      return ok(p, 201);
    },
    get_policy: (s, r) => {
      const p = s.policies.get(r.params.policy_id);
      if (!p) throw notFound('Policy');
      return ok(p);
    },
    update_policy: (s, r) => {
      const p = s.policies.get(r.params.policy_id);
      if (!p) throw notFound('Policy');
      checkPolicyWindow(s, r.body.metric_name ?? p.metric_name, r.body.evaluation_period ?? p.evaluation_period);
      const data = Object.fromEntries(Object.entries(r.body as Record<string, unknown>).filter(([, v]) => v !== null));
      Object.assign(p, data, { updated_at: s.now() });
      return ok(p);
    },
    delete_policy: (s, r) => {
      if (!s.policies.delete(r.params.policy_id)) throw notFound('Policy');
      return { status: 204 };
    },

    // ---- cluster profiles
    list_cluster_profiles: (s) => ok([...s.profiles.values()]),
    create_cluster_profile: (s, r) => {
      const at = s.now();
      const p: ClusterProfile = { cpu_max: r.body.cpu_max, ram_max: r.body.ram_max, id: s.uuid(), created_at: at, updated_at: at };
      s.profiles.set(p.id, p);
      return ok(p, 201);
    },
    get_cluster_profile: (s, r) => {
      const p = s.profiles.get(r.params.profile_id);
      if (!p) throw notFound('Cluster profile');
      return ok(p);
    },
    update_cluster_profile: (s, r) => {
      const p = s.profiles.get(r.params.profile_id);
      if (!p) throw notFound('Cluster profile');
      const data = Object.fromEntries(Object.entries(r.body as Record<string, unknown>).filter(([, v]) => v !== null));
      Object.assign(p, data, { updated_at: s.now() });
      return ok(p);
    },
    delete_cluster_profile: (s, r) => {
      const id = r.params.profile_id;
      if (!s.profiles.has(id)) throw notFound('Cluster profile');
      const users = [...s.groups.values()].filter((g) => g.cluster_configuration_profile_id === id).map((g) => g.name);
      if (users.length) throw new HttpError(409, `The profile is used by autoscaling group(s): ${users.join(', ')}`);
      s.profiles.delete(id);
      return { status: 204 };
    },

    // ---- instances
    list_instances: (s, r) => {
      const gid = r.query.autoscaling_group_id;
      const managed = managedFilter<Instance>(r.query, (i) => s.groups.get(i.autoscaling_group_id ?? ''));
      return ok([...s.instances.values()].filter((i) => (!gid || i.autoscaling_group_id === gid) && managed(i)));
    },
    get_instance: (s, r) => {
      const i = s.instances.get(r.params.vm_id);
      if (!i) throw notFound('Instance');
      return ok(i);
    },
    // like crud.request_instance_termination: gracefully an instance in service gets the
    // termination notice of its group (or goes to Terminating at once without one); force
    // skips notice, hooks and drain
    delete_instance: (s, r) => {
      const inst: Instance | undefined = s.instances.get(r.params.vm_id);
      if (!inst) throw notFound('Instance');
      const force = isTrue(r.query.force);
      const decrement = isTrue(r.query.decrement_desired_capacity);
      if (!inst.autoscaling_group_id && (!force || decrement)) {
        throw new HttpError(409, 'The instance is not in an autoscaling group: it can only be deleted right away');
      }
      const g = inst.autoscaling_group_id ? s.groups.get(inst.autoscaling_group_id) : undefined;
      if (inst.status === 'detaching') throw new HttpError(409, 'The instance is being detached from its group');
      // an instance in standby no longer counts towards the desired capacity
      if (decrement && !['failed', 'terminating', 'standby'].includes(inst.status)) {
        if (!g || g.desired_capacity <= g.min_size) throw new HttpError(409, 'The group is at min_size: lower min_size to scale it down');
        g.desired_capacity -= 1;
        g.updated_at = s.now();
      }
      const now = s.now();
      const failed = inst.status === 'failed';
      if (force || failed) {
        abandonActions(s, inst.instance_id);
        inst.lifecycle_state = 'Terminating:Proceed';
        inst.termination_time = null;
      } else if (inst.lifecycle_state === 'InService' && (g?.termination_notice_seconds ?? 0) > 0) {
        inst.lifecycle_state = 'InService:TerminationNotice';
        inst.termination_time = isoPlus(now, g!.termination_notice_seconds!);
      } else if (inst.lifecycle_state === 'InService' || inst.lifecycle_state?.startsWith('Pending') || inst.lifecycle_state === 'Standby' || inst.lifecycle_state === 'EnteringStandby') {
        abandonActions(s, inst.instance_id);
        inst.lifecycle_state = 'Terminating';
      }
      if (!failed) inst.status = 'terminating';
      if (inst.termination_requested !== 'immediate') inst.termination_requested = force ? 'immediate' : 'drain';
      inst.updated_at = now;
      if (g && !s.activities.some((a) => a.instance_id === inst.instance_id && a.activity === 'terminate' && a.status === 'InProgress')) {
        addActivity(s, g, {
          activity: 'terminate',
          instance_id: inst.instance_id,
          description: `Terminating VM: ${s.vms.get(inst.instance_id)?.name ?? inst.instance_id}`,
          cause: `Removal requested via the API${force ? ' (force)' : ''}${decrement ? '; the desired capacity was lowered' : '; the group launches a replacement'}`,
          status: 'InProgress',
        }, now);
      }
      return ok(inst, 202);
    },

    ...launchHandlers,
    ...lifecycleHandlers,
    ...balancingHandlers,
    ...groupBalancerHandlers,
    ...networkHandlers,
    ...affinityHandlers,
    ...refreshHandlers,
  };
}
