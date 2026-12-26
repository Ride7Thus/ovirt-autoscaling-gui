// The API v2 of ovirt-autoscaling, as its handlers (ovirt_autoscaling/api/app.py)
// and crud behave. Requests are already validated against the contract (a
// request outside the schema gets 422 with a list, like FastAPI); the
// handlers add the checks the backend makes in code (422 with a message,
// 404, 409). There is no controller: desired_capacity changes, instances do
// not follow.
import type { ClusterProfile, Group, Instance, Policy } from '@asg-ui/shared';
import { checkLaunch, DEFAULT_VERSION, launchHandlers } from './launch';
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

function checkPolicyWindow(s: Session, metric: string, period: number) {
  const requestMetric = metric === 'cpu_requests' || metric === 'ram_requests';
  if (!requestMetric && period < s.minEvaluationPeriod) {
    throw new HttpError(422, `evaluation_period must be at least ${s.minEvaluationPeriod} minutes with the ${s.metricsSource} metrics source`);
  }
}

const isTrue = (v: string | undefined) => v === 'true' || v === '1';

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
        version: '2.0.0',
        metrics_source: s.metricsSource,
        min_evaluation_period: s.minEvaluationPeriod,
        auth_plugin: 'role',
        controller: { ...s.controller },
      }),

    // ---- groups
    list_groups: (s) => ok([...s.groups.values()]),
    create_group: (s, r) => {
      const b = r.body;
      checkMinMax(b.min_size, b.max_size);
      checkProfile(s, b.cluster_configuration_profile_id);
      const version = b.launch_template_version ?? DEFAULT_VERSION;
      checkLaunch(s, b.launch_template_id, version, b.naming_template);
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
        kubernetes_node: b.kubernetes_node ?? false,
        id: s.uuid(),
        marked_for_deletion: false,
        created_at: at,
        updated_at: at,
      };
      s.groups.set(g.id, g);
      return ok(g, 201);
    },
    get_group: (s, r) => ok(group(s, r.params.group_id)),
    update_group: (s, r) => {
      const g = group(s, r.params.group_id);
      const b = r.body as Record<string, unknown>;
      checkMinMax(b.min_size as number | null, b.max_size as number | null);
      // like the API: null leaves a field as it is
      const data = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== null));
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
      Object.assign(g, data, { updated_at: s.now() });
      return ok(g);
    },
    delete_group: (s, r) => {
      const g = group(s, r.params.group_id);
      g.marked_for_deletion = true;
      g.updated_at = s.now();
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
      return ok([...s.instances.values()].filter((i) => !gid || i.autoscaling_group_id === gid));
    },
    get_instance: (s, r) => {
      const i = s.instances.get(r.params.vm_id);
      if (!i) throw notFound('Instance');
      return ok(i);
    },
    delete_instance: (s, r) => {
      const inst: Instance | undefined = s.instances.get(r.params.vm_id);
      if (!inst) throw notFound('Instance');
      const drain = isTrue(r.query.drain);
      const decrement = isTrue(r.query.decrement_desired_capacity);
      if (!inst.autoscaling_group_id && (drain || decrement)) {
        throw new HttpError(409, 'The instance is not in an autoscaling group: it can only be deleted right away');
      }
      if (decrement && inst.status !== 'failed' && inst.status !== 'terminating') {
        const g = s.groups.get(inst.autoscaling_group_id!);
        if (!g || g.desired_capacity <= g.min_size) throw new HttpError(409, 'The group is at min_size: lower min_size to scale it down');
        g.desired_capacity -= 1;
        g.updated_at = s.now();
      }
      inst.status = 'terminating';
      if (inst.termination_requested !== 'immediate') inst.termination_requested = drain ? 'drain' : 'immediate';
      inst.updated_at = s.now();
      return ok(inst, 202);
    },

    ...launchHandlers,
  };
}
