// Data hooks: one query per collection of the API, shared by all pages. The
// lists are small (no paging in the API), so pages filter on the client.
import { useMutation, useQueries, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import {
  ApiError,
  instanceName,
  type Activity,
  type ClusterProfile,
  type GroupNotification,
  type LifecycleAction,
  type LifecycleHook,
  type NotificationTarget,
  type EngineCatalog,
  type EngineItem,
  type EngineTemplate,
  type EngineVm,
  type Group,
  type GroupAffinityGroup,
  type GroupVnicProfile,
  type Instance,
  type InstanceRefresh,
  type LaunchTemplate,
  type LaunchTemplateVersion,
  type GroupBalancer,
  type LoadBalancerAttachment,
  type LoadBalancerMember,
  type Policy,
  type ProviderCatalog,
} from '@asg-ui/shared';
import { useApi, useAuth } from './auth';
import { useAutoRefresh } from './refresh';
import { useNotify } from '../components/Notifications';

export const keys = {
  groups: ['asg', 'groups'] as const,
  instances: ['asg', 'instances'] as const,
  policies: ['asg', 'policies'] as const,
  profiles: ['asg', 'cluster-profiles'] as const,
  info: ['asg', 'info'] as const,
  launchTemplates: ['asg', 'launch-templates'] as const,
  hooks: ['asg', 'lifecycle-hooks'] as const,
  actions: ['asg', 'lifecycle-actions'] as const,
  targets: ['asg', 'notification-targets'] as const,
  notifications: ['asg', 'group-notifications'] as const,
  activities: ['asg', 'activities'] as const,
  loadBalancers: ['asg', 'load-balancers'] as const,
  refreshes: ['asg', 'instance-refreshes'] as const,
  vms: ['engine', 'vms'] as const,
  templates: ['engine', 'templates'] as const,
  catalog: ['engine', 'catalog'] as const,
  provider: ['provider', 'catalog'] as const,
};

function useList<T>(key: QueryKey, fn: () => Promise<T[]>, enabled = true) {
  const { interval } = useAutoRefresh();
  return useQuery({ queryKey: key, queryFn: fn, refetchInterval: interval, enabled });
}

export function useGroups() {
  const api = useApi();
  return useList<Group>(keys.groups, async () => (await api.asg.GET('/v2/groups')).data!);
}

/** One group (GET /v2/groups/{id}); the list entry is the placeholder so the page renders at once. */
export function useGroup(id: string | undefined) {
  const api = useApi();
  const { interval } = useAutoRefresh();
  const list = useQueryClient().getQueryData<Group[]>(keys.groups);
  return useQuery<Group>({
    queryKey: [...keys.groups, 'one', id],
    queryFn: async () => (await api.asg.GET('/v2/groups/{group_id}', { params: { path: { group_id: id! } } })).data!,
    enabled: !!id,
    placeholderData: list?.find((g) => g.id === id),
    refetchInterval: interval,
    retry: false,
  });
}

/** All instances (GET /v2/instances). */
export function useInstances() {
  const api = useApi();
  return useList<Instance>(keys.instances, async () => (await api.asg.GET('/v2/instances')).data!);
}

/** Instances of one group (GET /v2/groups/{id}/instances). */
export function useGroupInstances(groupId: string | undefined) {
  const api = useApi();
  return useList<Instance>(
    [...keys.instances, 'group', groupId],
    async () => (await api.asg.GET('/v2/groups/{group_id}/instances', { params: { path: { group_id: groupId! } } })).data!,
    !!groupId,
  );
}

export function useInstance(vmId: string | undefined) {
  const api = useApi();
  const { interval } = useAutoRefresh();
  const list = useQueryClient().getQueryData<Instance[]>(keys.instances);
  return useQuery<Instance>({
    queryKey: [...keys.instances, 'one', vmId],
    queryFn: async () => (await api.asg.GET('/v2/instances/{vm_id}', { params: { path: { vm_id: vmId! } } })).data!,
    enabled: !!vmId,
    placeholderData: list?.find((i) => i.instance_id === vmId),
    refetchInterval: interval,
    retry: false,
  });
}

export function usePolicies(groupId: string | undefined) {
  const api = useApi();
  return useList<Policy>(
    [...keys.policies, groupId],
    async () => (await api.asg.GET('/v2/groups/{group_id}/policies', { params: { path: { group_id: groupId! } } })).data!,
    !!groupId,
  );
}

export function useProfiles() {
  const api = useApi();
  return useList<ClusterProfile>(keys.profiles, async () => (await api.asg.GET('/v2/cluster-profiles')).data!);
}

export function useInfo() {
  const api = useApi();
  const { interval } = useAutoRefresh();
  return useQuery({ queryKey: keys.info, queryFn: async () => (await api.asg.GET('/v2/info')).data!, refetchInterval: interval });
}

export function useLaunchTemplates() {
  const api = useApi();
  return useList<LaunchTemplate>(keys.launchTemplates, async () => (await api.asg.GET('/v2/launch-templates')).data!);
}

/** One launch template; the list entry is the placeholder. */
export function useLaunchTemplate(id: string | undefined) {
  const api = useApi();
  const { interval } = useAutoRefresh();
  const list = useQueryClient().getQueryData<LaunchTemplate[]>(keys.launchTemplates);
  return useQuery<LaunchTemplate>({
    queryKey: [...keys.launchTemplates, 'one', id],
    queryFn: async () => (await api.asg.GET('/v2/launch-templates/{launch_template_id}', { params: { path: { launch_template_id: id! } } })).data!,
    enabled: !!id,
    placeholderData: list?.find((x) => x.id === id),
    refetchInterval: interval,
    retry: false,
  });
}

/** Versions of a launch template, newest first. */
export function useLaunchVersions(id: string | undefined) {
  const api = useApi();
  return useList<LaunchTemplateVersion>(
    [...keys.launchTemplates, 'versions', id],
    async () => (await api.asg.GET('/v2/launch-templates/{launch_template_id}/versions', { params: { path: { launch_template_id: id! } } })).data!,
    !!id,
  );
}

/** The version a reference stands for ('$Default', '$Latest' or a number), as the service resolves it. */
export function useLaunchVersion(id: string | undefined, ref: string | undefined) {
  const api = useApi();
  const { interval } = useAutoRefresh();
  return useQuery<LaunchTemplateVersion>({
    queryKey: [...keys.launchTemplates, 'versions', id, 'ref', ref],
    queryFn: async () =>
      (await api.asg.GET('/v2/launch-templates/{launch_template_id}/versions/{version}', { params: { path: { launch_template_id: id!, version: ref! } } })).data!,
    enabled: !!id && !!ref,
    refetchInterval: interval,
    retry: false,
  });
}

/** Lifecycle hooks of a group. */
export function useHooks(groupId: string | undefined) {
  const api = useApi();
  return useList<LifecycleHook>(
    [...keys.hooks, groupId],
    async () => (await api.asg.GET('/v2/groups/{group_id}/lifecycle-hooks', { params: { path: { group_id: groupId! } } })).data!,
    !!groupId,
  );
}

/** Lifecycle actions of an instance (open and completed ones of its transition). */
export function useInstanceActions(vmId: string | undefined) {
  const api = useApi();
  return useList<LifecycleAction>(
    [...keys.actions, vmId],
    async () => (await api.asg.GET('/v2/instances/{vm_id}/lifecycle-actions', { params: { path: { vm_id: vmId! } } })).data!,
    !!vmId,
  );
}

export function useTargets() {
  const api = useApi();
  return useList<NotificationTarget>(keys.targets, async () => (await api.asg.GET('/v2/notification-targets')).data!);
}

/** The notifications of a group: which events go to which target. */
export function useGroupNotifications(groupId: string | undefined) {
  const api = useApi();
  return useList<GroupNotification>(
    [...keys.notifications, groupId],
    async () => (await api.asg.GET('/v2/groups/{group_id}/notifications', { params: { path: { group_id: groupId! } } })).data!,
    !!groupId,
  );
}

/** Scaling activities of a group, newest first. */
export function useActivities(groupId: string | undefined, limit = 100) {
  const api = useApi();
  return useList<Activity>(
    [...keys.activities, groupId, limit],
    async () => (await api.asg.GET('/v2/groups/{group_id}/activities', { params: { path: { group_id: groupId! }, query: { limit } } })).data!,
    !!groupId,
  );
}

/** The last activities of all groups, the newest first; read twice as often as the lists. */
export function useAllActivities(limit: number) {
  const api = useApi();
  const { interval } = useAutoRefresh();
  return useQuery<Activity[]>({
    queryKey: [...keys.activities, 'all', limit],
    queryFn: async () => (await api.asg.GET('/v2/activities', { params: { query: { limit } } })).data!,
    refetchInterval: interval && interval / 2,
    retry: false,
  });
}

/** Instance refreshes of a group, the newest first (the active one, if any, is the first). */
export function useRefreshes(groupId: string | undefined) {
  const api = useApi();
  return useList<InstanceRefresh>(
    [...keys.refreshes, groupId],
    async () => (await api.asg.GET('/v2/groups/{group_id}/instance-refreshes', { params: { path: { group_id: groupId! } } })).data!,
    !!groupId,
  );
}

/** The vNIC profiles the service keeps for the NICs of a group (refreshed with the groups: an edit changes them). */
export function useGroupVnicProfiles(groupId: string | undefined) {
  const api = useApi();
  return useList<GroupVnicProfile>(
    [...keys.groups, 'vnic-profiles', groupId],
    async () => (await api.asg.GET('/v2/groups/{group_id}/vnic-profiles', { params: { path: { group_id: groupId! } } })).data!,
    !!groupId,
  );
}

/** The affinity groups the service keeps for a group (affinity with a rule), current and former. */
export function useGroupAffinityGroups(groupId: string | undefined) {
  const api = useApi();
  return useList<GroupAffinityGroup>(
    [...keys.groups, 'affinity-groups', groupId],
    async () => (await api.asg.GET('/v2/groups/{group_id}/affinity-groups', { params: { path: { group_id: groupId! } } })).data!,
    !!groupId,
  );
}

/** Load balancer pools attached to a group, with their member counts. */
export function useLoadBalancers(groupId: string | undefined) {
  const api = useApi();
  return useList<LoadBalancerAttachment>(
    [...keys.loadBalancers, groupId],
    async () => (await api.asg.GET('/v2/groups/{group_id}/load-balancers', { params: { path: { group_id: groupId! } } })).data!,
    !!groupId,
  );
}

/** The load balancer the service makes for a group, and former ones being deleted. */
export function useGroupBalancers(groupId: string | undefined) {
  const api = useApi();
  return useList<GroupBalancer>(
    [...keys.loadBalancers, 'own', groupId],
    async () => (await api.asg.GET('/v2/groups/{group_id}/load-balancer', { params: { path: { group_id: groupId! } } })).data!,
    !!groupId,
  );
}

/** Members of the instances of a group in one attached pool. */
export function useLbMembers(attachmentId: string | undefined) {
  const api = useApi();
  return useList<LoadBalancerMember>(
    [...keys.loadBalancers, 'members', attachmentId],
    async () => (await api.asg.GET('/v2/load-balancer-attachments/{attachment_id}/members', { params: { path: { attachment_id: attachmentId! } } })).data!,
    !!attachmentId,
  );
}

/** The members of one instance in all pools of its group. */
export function useInstanceMembers(groupId: string | undefined, vmId: string) {
  const api = useApi();
  const attachments = useLoadBalancers(groupId);
  const { interval } = useAutoRefresh();
  const members = useQueries({
    queries: (attachments.data ?? []).map((a) => ({
      queryKey: [...keys.loadBalancers, 'members', a.id],
      queryFn: async () => (await api.asg.GET('/v2/load-balancer-attachments/{attachment_id}/members', { params: { path: { attachment_id: a.id } } })).data!,
      refetchInterval: interval,
    })),
  });
  return {
    attachments,
    rows: attachments.data ? members.flatMap((q) => (q.data ?? []).filter((m) => m.instance_id === vmId)) : undefined,
    isLoading: attachments.isLoading || members.some((q) => q.isLoading),
    error: attachments.error ?? members.find((q) => q.error)?.error,
    refetch: () => {
      attachments.refetch();
      for (const q of members) q.refetch();
    },
  };
}

/** GET of the BFF engine API with the token; a 401 asks WebAdmin for a fresh token. */
function useEngine<T>(key: readonly string[], path: string, pick: (body: any) => T) {
  const { state, refreshToken } = useAuth();
  const token = state.status === 'ready' ? state.token : '';
  const { interval } = useAutoRefresh();
  return useQuery({
    queryKey: [...key, token],
    queryFn: async (): Promise<T> => {
      const r = await fetch(path, { headers: { 'X-Auth-Token': token } });
      const body = await r.json().catch(() => null);
      if (r.status === 401) refreshToken();
      if (!r.ok) throw ApiError.fromBody(r.status, body);
      return pick(body);
    },
    enabled: !!token,
    retry: false,
    refetchInterval: interval ? interval * 3 : false,
  });
}

/**
 * VMs from the engine (names, status, host of instances). Optional: errors
 * leave the map empty and the UI falls back to the name the controller gives.
 */
export function useVms() {
  const q = useEngine<EngineVm[]>(keys.vms, './api/engine/vms', (b) => b.vms);
  const byId = new Map((q.data ?? []).map((v) => [v.id, v]));
  return { ...q, byId };
}

/** Templates from the engine (names for template_id, the choice in the launch template dialog). */
export function useTemplates() {
  const q = useEngine<EngineTemplate[]>(keys.templates, './api/engine/templates', (b) => b.templates);
  const byId = new Map((q.data ?? []).map((v) => [v.id, v]));
  return { ...q, byId };
}

export type CatalogKind = Exclude<keyof EngineCatalog, 'unavailable'>;

/**
 * What a launch template version may name (clusters, hosts, profiles, affinity, instance
 * types). `names` resolves an id of any kind; `has(kind)` tells whether the engine gave
 * that list (without it the dialogs take IDs).
 */
export function useCatalog() {
  const q = useEngine<EngineCatalog>(keys.catalog, './api/engine/catalog', (b) => b);
  const byId = new Map<string, EngineItem>();
  for (const [k, items] of Object.entries(q.data ?? {})) if (k !== 'unavailable') for (const x of items as EngineItem[]) byId.set(x.id, x);
  const has = (kind: CatalogKind) => !!q.data && !q.data.unavailable.includes(kind);
  return { ...q, byId, has };
}

/**
 * Load balancers, listeners, pools, subnets and security groups of ovirt-provider-ovn (names
 * for the ids of attachments and NICs, the choices of the dialogs). Optional: without it the
 * UI shows ids.
 */
export function useProviderCatalog() {
  const q = useEngine<ProviderCatalog>(keys.provider, './api/provider/catalog', (b) => b);
  const d = q.data;
  return {
    ...q,
    loadBalancers: new Map((d?.loadBalancers ?? []).map((x) => [x.id, x])),
    listeners: new Map((d?.listeners ?? []).map((x) => [x.id, x])),
    pools: new Map((d?.pools ?? []).map((x) => [x.id, x])),
    subnets: new Map((d?.subnets ?? []).map((x) => [x.id, x])),
    securityGroups: new Map((d?.securityGroups ?? []).map((x) => [x.id, x])),
    certificates: new Map((d?.certificates ?? []).map((x) => [x.id, x])),
  };
}

export interface KnownName {
  kind: 'pool' | 'loadBalancer' | 'vm';
  name: string;
  /** of a pool */
  loadBalancerId?: string;
  /** of the load balancer: ovn or envoy */
  provider?: string;
}

/** Names of the objects that texts of the service name by id. */
export function useKnownNames(): Map<string, KnownName> {
  const vms = useVms();
  const provider = useProviderCatalog();
  const names = new Map<string, KnownName>();
  for (const x of vms.data ?? []) names.set(x.id, { kind: 'vm', name: x.name });
  for (const x of provider.data?.loadBalancers ?? []) if (x.name) names.set(x.id, { kind: 'loadBalancer', name: x.name, provider: x.provider });
  for (const x of provider.data?.pools ?? [])
    if (x.name) names.set(x.id, { kind: 'pool', name: x.name, loadBalancerId: x.loadBalancerId, provider: provider.loadBalancers.get(x.loadBalancerId ?? '')?.provider });
  return names;
}

/**
 * Mutation with a toast on success, invalidating the given collections.
 * Errors are returned to the caller (dialogs show them inline).
 */
export function useApiMutation<A, R>(fn: (args: A) => Promise<R>, opts: { invalidate: QueryKey[]; success?: (args: A, result: R) => string }) {
  const qc = useQueryClient();
  const notify = useNotify();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (result, args) => {
      await Promise.all(opts.invalidate.map((k) => qc.invalidateQueries({ queryKey: k })));
      if (opts.success) notify.success(opts.success(args, result));
    },
  });
}

export function indexBy<T extends { id: string }>(items: T[] | undefined): Map<string, T> {
  return new Map((items ?? []).map((i) => [i.id, i]));
}

/** The VM name of an instance: from the engine, else as the controller makes it. */
export function nameOf(i: Instance, vms: Map<string, EngineVm>, groups: Map<string, Group>): string {
  const vm = vms.get(i.instance_id);
  if (vm) return vm.name;
  const g = i.autoscaling_group_id ? groups.get(i.autoscaling_group_id) : undefined;
  return g ? instanceName(g.naming_template, i.id) : i.instance_id.slice(0, 8);
}
