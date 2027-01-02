// New / Edit group. The VMs start from a launch template version: a number,
// $Default or $Latest (resolved when a VM is launched). Edit sends only the
// fields that changed; a removed instance maintenance policy is sent as null.
// While an instance refresh is active the launch template cannot change.
// Network: NICs of the VMs on networks of the group, each with security groups
// of ovirt-provider-ovn (only on an external network); none: as the launch template.
// Hosts: the affinity group of the VMs (GroupAffinity.tsx). Load balancing: a load
// balancer made for a new group (GroupBalancer.tsx).
import { FlexItem, FormSection, FormSelect, FormSelectOption, TextInput } from '@patternfly/react-core';
import { useState } from 'react';
import { instanceName, type EngineItem, type Group, type GroupCreate, type GroupUpdate, type HealthCheckType, type LaunchTemplate, type NetworkInterface, type ScalingMode } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useCatalog, useGroups, useLaunchTemplates, useLaunchVersions, useProfiles, useProviderCatalog, useRefreshes } from '../../app/data';
import { DAY, DEFAULT_VERSION, isRefreshActive, LATEST_VERSION, profileLabel } from '../../app/format';
import { usable } from '../../app/managed';
import { FormModal } from '../../components/Dialogs';
import { CheckList, EngineSelect } from '../../components/EngineFields';
import { Checkbox, FormGroup, Radio } from '../../components/Help';
import { useNotify } from '../../components/Notifications';
import { RowsEditor, rowId } from '../../components/RowsEditor';
import { rowsToTags, tagRows, TagsEditor, type TagRow } from '../../components/TagsEditor';
import { useT, type T } from '../../i18n';
import { affinityError, AffinitySection, affinitySetting, affinityState, type AffinityState } from './GroupAffinity';
import { balancerErrors, BalancerSection, balancerSetting, balancerState, type BalancerState } from './GroupBalancer';
import { digits, fieldError, fieldWarning, isInt, Narrow, UUID_RE } from './fields';
import { REASON_MAX } from './Processes';

/** The instance maintenance policy of a group in words. */
export function maintenanceText(g: Pick<Group, 'instance_maintenance_policy'>, t: T): string {
  const p = g.instance_maintenance_policy;
  if (!p) return t('group.maintenanceNone');
  const how = p.max_healthy_percentage > 100 ? t('group.maintenanceLaunchFirst') : t('group.maintenanceTerminateFirst');
  return t('group.maintenanceValue', { min: p.min_healthy_percentage, max: p.max_healthy_percentage, how });
}

/** $Default, $Latest and the versions of a launch template (with the one chosen even when unknown). */
export function LaunchVersionSelect({ id, lt, ltId, value, onChange, isDisabled }: { id: string; lt: LaunchTemplate | undefined; ltId: string; value: string; onChange: (v: string) => void; isDisabled?: boolean }) {
  const { t } = useT();
  const ltVersions = useLaunchVersions(ltId || undefined);
  return (
    <FormSelect id={id} value={value} onChange={(_e, v) => onChange(v)} isDisabled={isDisabled || !ltId}>
      <FormSelectOption value={DEFAULT_VERSION} label={lt ? t('lt.refDefaultNow', { n: lt.default_version }) : t('lt.refDefault')} />
      <FormSelectOption value={LATEST_VERSION} label={lt ? t('lt.refLatestNow', { n: lt.latest_version }) : t('lt.refLatest')} />
      {value !== DEFAULT_VERSION && value !== LATEST_VERSION && !ltVersions.data?.some((v) => String(v.version_number) === value) && (
        <FormSelectOption value={value} label={t('lt.versionN', { n: value })} />
      )}
      {(ltVersions.data ?? []).map((v) => (
        <FormSelectOption key={v.version_number} value={String(v.version_number)} label={`${t('lt.versionN', { n: v.version_number })}${v.description ? ` — ${v.description}` : ''}`} />
      ))}
    </FormSelect>
  );
}

interface State {
  name: string;
  ltId: string;
  ltVersion: string;
  profileId: string;
  naming: string;
  min: string;
  max: string;
  desired: string;
  mode: ScalingMode;
  softScaleDown: boolean;
  notice: string;
  protectNew: boolean;
  healthCheck: HealthCheckType;
  grace: string;
  /** only for a new group: created with ReplaceUnhealthy suspended; later the dialog of Processes.tsx */
  keepUnhealthy: boolean;
  keepReason: string;
  maintenance: boolean;
  minHealthy: string;
  maxHealthy: string;
  lifetime: boolean;
  lifetimeDays: string;
  tags: TagRow[];
  nics: NicRow[];
  affinity: AffinityState;
  /** only for a new group: later it is changed on the Load balancing tab */
  balancer: BalancerState;
}

interface NicRow {
  id: number;
  nic: string;
  networkId: string;
  /** none: the default security group of the provider */
  securityGroupIds: string[];
}

const nicRows = (g?: Group): NicRow[] =>
  (g?.network_interfaces ?? []).map((x) => ({ id: rowId(), nic: x.nic, networkId: x.network_id, securityGroupIds: x.security_group_ids ?? [] }));

/** The NICs as the API takes them: no security groups is null (the default of the provider). */
const interfaces = (rows: NicRow[]): NetworkInterface[] =>
  rows.map((r) => ({ nic: r.nic.trim(), network_id: r.networkId.trim(), security_group_ids: r.securityGroupIds.length ? r.securityGroupIds : null }));

function fromGroup(g?: Group): State {
  const p = g?.instance_maintenance_policy;
  return {
    name: g?.name ?? '',
    ltId: g?.launch_template_id ?? '',
    ltVersion: g?.launch_template_version ?? DEFAULT_VERSION,
    profileId: g?.cluster_configuration_profile_id ?? '',
    naming: g?.naming_template ?? '',
    min: String(g?.min_size ?? 1),
    max: String(g?.max_size ?? 3),
    desired: String(g?.desired_capacity ?? 1),
    mode: g?.scaling_mode ?? 'manual',
    softScaleDown: g?.soft_scale_down_enabled ?? true,
    notice: String(g?.termination_notice_seconds ?? 120),
    protectNew: g?.new_instances_protected_from_scale_in ?? false,
    healthCheck: g?.health_check_type ?? 'ovirt',
    grace: String(g?.health_check_grace_period ?? 300),
    keepUnhealthy: false,
    keepReason: '',
    maintenance: !!p,
    // AWS proposes 90 / 120 for a new policy
    minHealthy: String(p?.min_healthy_percentage ?? 90),
    maxHealthy: String(p?.max_healthy_percentage ?? 120),
    lifetime: !!g?.max_instance_lifetime,
    lifetimeDays: String(g?.max_instance_lifetime ? Math.max(1, Math.round(g.max_instance_lifetime / DAY)) : 30),
    tags: tagRows(g?.tags),
    nics: nicRows(g),
    affinity: affinityState(g?.affinity),
    balancer: balancerState(),
  };
}

/** "md-test — Default (external)": the data center only when another network has the name. */
function networkLabel(x: EngineItem, all: EngineItem[], t: T): string {
  const named = all.filter((n) => n.name === x.name).length > 1 && x.dataCenter ? `${x.name} — ${x.dataCenter}` : x.name;
  return x.external ? `${named} (${t('group.networkExternal')})` : named;
}

/** The first NIC name given twice. */
function dupe(names: string[]): string | undefined {
  const seen = new Set<string>();
  for (const n of names.filter(Boolean)) {
    if (seen.has(n)) return n;
    seen.add(n);
  }
  return undefined;
}

/** The checks of NetworkInterface, and what the catalogs tell (security groups need an external network). */
function nicsError(rows: NicRow[], networks: Map<string, EngineItem> | undefined, t: T): string | undefined {
  if (rows.some((r) => !r.nic.trim() || !r.networkId.trim())) return t('group.nicIncomplete');
  const twice = dupe(rows.map((r) => r.nic.trim()));
  if (twice) return t('lt.nicTwice', { nic: twice });
  if (rows.some((r) => !UUID_RE.test(r.networkId.trim()) || r.securityGroupIds.some((x) => !UUID_RE.test(x)))) return t('lt.badId');
  const internal = rows.find((r) => r.securityGroupIds.length && networks?.get(r.networkId)?.external === false);
  if (internal) return t('group.sgNeedExternal', { nic: internal.nic.trim(), network: networks!.get(internal.networkId)!.name });
  return undefined;
}

/** The checks of InstanceMaintenancePolicy (ranges and its model_validator). */
function maintenanceError(s: State, t: T): string | undefined {
  if (!s.maintenance) return undefined;
  const min = Number(s.minHealthy);
  const max = Number(s.maxHealthy);
  if (!isInt(s.minHealthy) || min > 100) return t('group.minHealthyRange');
  if (!isInt(s.maxHealthy) || max < 100 || max > 200) return t('group.maxHealthyRange');
  if (min === 100 && max === 100) return t('group.maintenanceBoth100');
  if (max - min > 100) return t('group.maintenanceSpread');
  return undefined;
}

const NAME_RE = /^[A-Za-z0-9_.-]+$/;

export function GroupDialog({ group, onClose, onCreated }: { group?: Group; onClose: () => void; onCreated?: (g: Group) => void }) {
  const { t } = useT();
  const api = useApi();
  const notify = useNotify();
  const launchTemplates = useLaunchTemplates();
  const profiles = useProfiles();
  const groups = useGroups();
  const [s, setS] = useState<State>(() => fromGroup(group));
  const set = <K extends keyof State>(k: K, v: State[K]) => setS((x) => ({ ...x, [k]: v }));
  const isNew = !group;
  const lt = launchTemplates.data?.find((x) => x.id === s.ltId);
  const refreshes = useRefreshes(group?.id);
  const refreshing = !isNew && !!refreshes.data?.some(isRefreshActive);
  const catalog = useCatalog();
  const provider = useProviderCatalog();
  const networks = catalog.has('networks') ? new Map((catalog.data?.networks ?? []).map((x) => [x.id, x])) : undefined;
  // without the provider catalog (or its security groups) the security groups are IDs
  const sgAvailable = !provider.isError && (provider.isLoading || !provider.data?.unavailable.includes('securityGroups'));
  const securityGroups: EngineItem[] = [...provider.securityGroups.values()].map((x) => ({ id: x.id, name: x.name || x.id }));

  const min = Number(s.min);
  const max = Number(s.max);
  const desired = Number(s.desired);
  const { tags, error: tagError } = rowsToTags(s.tags);
  // names are unique (the service answers 409); a group being deleted holds its name until it is gone
  const namesake = groups.data?.find((x) => x.name === s.name.trim() && x.id !== group?.id);
  const errors = {
    name: !s.name.trim()
      ? t('common.required')
      : namesake
        ? t(namesake.marked_for_deletion ? 'group.nameTakenDeleting' : 'group.nameTaken')
        : undefined,
    lt: !s.ltId ? t('group.chooseLaunchTemplate') : undefined,
    profile: !s.profileId ? t('group.chooseProfile') : undefined,
    naming: !s.naming.trim() ? t('common.required') : !NAME_RE.test(s.naming.trim()) ? t('group.namingChars') : undefined,
    min: !isInt(s.min) ? t('common.required') : undefined,
    max: !isInt(s.max) ? t('common.required') : isInt(s.min) && min > max ? t('group.minMax') : undefined,
    desired: !isInt(s.desired) ? t('common.required') : isInt(s.min) && isInt(s.max) && min <= max && (desired < min || desired > max) ? t('group.desiredRange', { min, max }) : undefined,
    tags: !tagError ? undefined : tagError.kind === 'keyRequired' ? t('group.tagKeyRequired') : t('group.tagDuplicate', { key: tagError.key }),
    notice: !isInt(s.notice) || (Number(s.notice) !== 0 && (Number(s.notice) < 60 || Number(s.notice) > 3600)) ? t('group.noticeRange') : undefined,
    grace: !isInt(s.grace) || Number(s.grace) > 7200 ? t('group.graceRange') : undefined,
    maintenance: maintenanceError(s, t),
    lifetime: s.lifetime && (!isInt(s.lifetimeDays) || Number(s.lifetimeDays) < 1 || Number(s.lifetimeDays) > 365) ? t('group.lifetimeRange') : undefined,
    nics: nicsError(s.nics, networks, t),
    affinity: affinityError(s.affinity, t),
  };
  const balancer = balancerErrors(s.balancer, t);
  const valid = ![...Object.values(errors), ...Object.values(balancer)].some(Boolean);
  const policy = s.maintenance ? { min_healthy_percentage: Number(s.minHealthy), max_healthy_percentage: Number(s.maxHealthy) } : null;
  const lifetime = s.lifetime ? Number(s.lifetimeDays) * DAY : null;

  const save = useApiMutation(
    async (): Promise<Group> => {
      const full: GroupCreate = {
        name: s.name.trim(),
        launch_template_id: s.ltId,
        launch_template_version: s.ltVersion,
        cluster_configuration_profile_id: s.profileId,
        naming_template: s.naming.trim(),
        min_size: min,
        max_size: max,
        desired_capacity: desired,
        scaling_mode: s.mode,
        soft_scale_down_enabled: s.softScaleDown,
        termination_notice_seconds: Number(s.notice),
        new_instances_protected_from_scale_in: s.protectNew,
        health_check_type: s.healthCheck,
        health_check_grace_period: Number(s.grace),
        instance_maintenance_policy: policy,
        max_instance_lifetime: lifetime,
        tags,
        network_interfaces: interfaces(s.nics),
        affinity: affinitySetting(s.affinity),
      };
      if (isNew) {
        // suspended from the start: between two requests the group could replace instances already
        const suspended = s.keepUnhealthy ? { suspended_processes: [{ process: 'ReplaceUnhealthy' as const, reason: s.keepReason.trim() || null }] } : {};
        return (await api.asg.POST('/v2/groups', { body: { ...full, ...suspended, load_balancer: balancerSetting(s.balancer) } })).data!;
      }
      const before = fromGroup(group);
      const changed: GroupUpdate = {};
      const diff = <K extends keyof GroupUpdate>(k: K, f: Exclude<keyof State, 'tags' | 'nics' | 'affinity' | 'balancer' | 'keepUnhealthy' | 'keepReason' | 'maintenance' | 'minHealthy' | 'maxHealthy' | 'lifetime' | 'lifetimeDays'>) => {
        if (s[f] !== before[f]) changed[k] = full[k as keyof GroupCreate] as GroupUpdate[K];
      };
      diff('name', 'name');
      diff('launch_template_id', 'ltId');
      diff('launch_template_version', 'ltVersion');
      diff('cluster_configuration_profile_id', 'profileId');
      diff('naming_template', 'naming');
      diff('min_size', 'min');
      diff('max_size', 'max');
      diff('desired_capacity', 'desired');
      diff('scaling_mode', 'mode');
      diff('soft_scale_down_enabled', 'softScaleDown');
      diff('termination_notice_seconds', 'notice');
      diff('new_instances_protected_from_scale_in', 'protectNew');
      diff('health_check_type', 'healthCheck');
      diff('health_check_grace_period', 'grace');
      if (JSON.stringify(policy) !== JSON.stringify(group.instance_maintenance_policy ?? null)) changed.instance_maintenance_policy = policy;
      // a lifetime of no whole days (set via the API) stays unless it was edited
      if (s.lifetime !== before.lifetime || (s.lifetime && s.lifetimeDays !== before.lifetimeDays)) changed.max_instance_lifetime = lifetime;
      if (JSON.stringify(tags) !== JSON.stringify(group.tags ?? {})) changed.tags = tags;
      // [] puts the VMs back on the profiles of the launch template
      if (JSON.stringify(full.network_interfaces) !== JSON.stringify(interfaces(before.nics))) changed.network_interfaces = full.network_interfaces;
      // null: the VMs leave the affinity groups, and the one the service made is removed
      if (JSON.stringify(full.affinity) !== JSON.stringify(affinitySetting(before.affinity))) changed.affinity = full.affinity;
      if (!Object.keys(changed).length) return group;
      return (await api.asg.PATCH('/v2/groups/{group_id}', { params: { path: { group_id: group.id } }, body: changed })).data!;
    },
    {
      // the load balancer of the group has its name
      invalidate: [keys.groups, keys.loadBalancers, keys.provider],
      success: (_a, g) => t(isNew ? 'common.created' : 'common.updated', { kind: t('kind.group'), name: g.name }),
    },
  );

  const templates = usable(launchTemplates.data, group?.launch_template_id);
  const noTemplates = !!launchTemplates.data && templates.length === 0;

  return (
    <FormModal
      id="group"
      title={t(isNew ? 'group.newTitle' : 'group.editTitle')}
      isOpen
      onClose={onClose}
      onSubmit={async () => {
        const g = await save.mutateAsync(undefined);
        for (const w of g.warnings ?? []) notify.warning(w);
        if (isNew) onCreated?.(g);
      }}
      canSubmit={valid}
      variant="large"
    >
      <FormGroup label={t('common.name')} fieldId="group-name" isRequired>
        <TextInput id="group-name" value={s.name} onChange={(_e, v) => set('name', v)} isRequired autoFocus maxLength={255} validated={namesake ? 'error' : 'default'} />
        {namesake && fieldError(errors.name, 'name')}
      </FormGroup>
      <FormGroup label={t('group.launchTemplate')} help={t('group.launchTemplateHelp')} fieldId="group-lt" isRequired>
        <FormSelect
          id="group-lt"
          value={s.ltId}
          onChange={(_e, v) => setS((x) => ({ ...x, ltId: v, ltVersion: DEFAULT_VERSION }))}
          validated={noTemplates ? 'error' : 'default'}
          isDisabled={refreshing}
        >
          <FormSelectOption value="" label={launchTemplates.isLoading ? t('common.loading') : noTemplates ? t('group.noLaunchTemplates') : t('group.chooseLaunchTemplate')} isPlaceholder isDisabled />
          {templates.map((x) => (
            <FormSelectOption key={x.id} value={x.id} label={x.description ? `${x.name} — ${x.description}` : x.name} />
          ))}
        </FormSelect>
        {noTemplates ? fieldError(t('group.noLaunchTemplates'), 'lt') : refreshing ? fieldWarning(t('group.refreshLocked'), 'refresh-locked') : null}
      </FormGroup>
      <FormGroup label={t('group.launchVersion')} help={t('group.launchVersionHelp')} fieldId="group-version" isRequired>
        <Narrow width={420}>
          <LaunchVersionSelect id="group-version" lt={lt} ltId={s.ltId} value={s.ltVersion} onChange={(v) => set('ltVersion', v)} isDisabled={refreshing} />
        </Narrow>
      </FormGroup>
      <FormGroup label={t('group.profile')} help={t('group.profileHelp')} fieldId="group-profile" isRequired>
        <FormSelect id="group-profile" value={s.profileId} onChange={(_e, v) => set('profileId', v)}>
          <FormSelectOption value="" label={profiles.data?.length === 0 ? t('group.noProfiles') : t('group.chooseProfile')} isPlaceholder isDisabled />
          {(profiles.data ?? []).map((p) => (
            <FormSelectOption key={p.id} value={p.id} label={`${profileLabel(p, t)} (${p.id.slice(0, 8)})`} />
          ))}
        </FormSelect>
      </FormGroup>
      <FormGroup label={t('group.naming')} help={t('group.namingHelp', { example: instanceName(s.naming.trim() || 'web', '000000-3f9a2c') })} fieldId="group-naming" isRequired>
        <Narrow width={260}>
          <TextInput id="group-naming" value={s.naming} onChange={(_e, v) => set('naming', v)} placeholder="web" validated={errors.naming && s.naming ? 'error' : 'default'} />
        </Narrow>
        {errors.naming && s.naming ? fieldError(errors.naming, 'naming') : null}
      </FormGroup>

      <FormSection title={t('group.sectionNetwork')}>
        <FormGroup label={t('group.nics')} help={t(s.nics.length ? 'group.nicsHelp' : 'group.nicsNoneHelp')} fieldId="group-nics" role="group">
          <RowsEditor<NicRow>
            id="group-nic"
            rows={s.nics}
            onChange={(rows) => set('nics', rows)}
            make={() => ({ nic: `nic${s.nics.length + 1}`, networkId: '', securityGroupIds: [] })}
            addLabel={t('lt.nicAdd')}
            removeLabel={t('lt.nicRemove')}
            render={(r, i, update) => {
              const net = networks?.get(r.networkId);
              return (
                <>
                  <FlexItem style={{ width: 100 }}>
                    <TextInput id={`group-nic-name-${i}`} aria-label={t('lt.nicName')} placeholder="nic1" value={r.nic} onChange={(_e, v) => update({ nic: v })} />
                  </FlexItem>
                  <FlexItem style={{ width: 240 }}>
                    <EngineSelect
                      id={`group-nic-network-${i}`}
                      value={r.networkId}
                      // an internal network takes no security groups
                      onChange={(v) => update({ networkId: v, securityGroupIds: networks?.get(v)?.external === false ? [] : r.securityGroupIds })}
                      items={catalog.data?.networks ?? []}
                      available={catalog.isLoading || !!networks}
                      loading={catalog.isLoading}
                      empty={t('group.chooseNetwork')}
                      label={(x) => networkLabel(x, catalog.data?.networks ?? [], t)}
                    />
                  </FlexItem>
                  <FlexItem flex={{ default: 'flex_1' }} data-testid={`group-nic-sg-cell-${i}`}>
                    {net?.external === false ? (
                      <span className="asg-muted">{t('group.sgInternal')}</span>
                    ) : (
                      <CheckList
                        id={`group-nic-sg-${i}`}
                        items={securityGroups}
                        selected={r.securityGroupIds}
                        onChange={(v) => update({ securityGroupIds: v })}
                        available={sgAvailable}
                        empty={t('group.sgNone')}
                      />
                    )}
                  </FlexItem>
                </>
              );
            }}
          />
          {errors.nics && fieldError(errors.nics, 'nics')}
        </FormGroup>
      </FormSection>

      <AffinitySection
        value={s.affinity}
        onChange={(v) => set('affinity', v)}
        groupName={s.name.trim()}
        ltId={s.ltId}
        ltVersion={s.ltVersion}
        max={isInt(s.max) ? max : undefined}
        error={errors.affinity}
      />

      {isNew && <BalancerSection value={s.balancer} onChange={(v) => set('balancer', v)} errors={balancer} catalog={provider} lbHealthCheck={s.healthCheck === 'lb'} />}

      <FormSection title={t('group.sectionSize')}>
        <FormGroup label={t('group.min')} fieldId="group-min" isRequired>
          <Narrow>
            <TextInput id="group-min" value={s.min} onChange={(_e, v) => set('min', digits(v))} />
          </Narrow>
        </FormGroup>
        <FormGroup label={t('group.max')} fieldId="group-max" isRequired>
          <Narrow>
            <TextInput id="group-max" value={s.max} onChange={(_e, v) => set('max', digits(v))} validated={errors.max ? 'error' : 'default'} />
          </Narrow>
          {errors.max && fieldError(errors.max, 'max')}
        </FormGroup>
        <FormGroup label={t('group.desired')} help={t('group.desiredHelp')} fieldId="group-desired" isRequired>
          <Narrow>
            <TextInput id="group-desired" value={s.desired} onChange={(_e, v) => set('desired', digits(v))} validated={errors.desired ? 'error' : 'default'} />
          </Narrow>
          {errors.desired && fieldError(errors.desired, 'desired')}
        </FormGroup>
        <FormGroup label={t('group.mode')} fieldId="group-mode" role="radiogroup" isInline>
          <Radio id="group-mode-manual" name="group-mode" label={t('group.modeManual')} description={t('group.modeManualHelp')} isChecked={s.mode === 'manual'} onChange={() => set('mode', 'manual')} />
          <Radio id="group-mode-metrics" name="group-mode" label={t('group.modeMetrics')} description={t('group.modeMetricsHelp')} isChecked={s.mode === 'metrics'} onChange={() => set('mode', 'metrics')} />
        </FormGroup>
      </FormSection>

      <FormSection title={t('group.sectionScaleIn')}>
        <FormGroup label={t('group.noticeLabel')} help={t('group.noticeHelp')} fieldId="group-notice" isRequired>
          <Narrow>
            <TextInput id="group-notice" value={s.notice} onChange={(_e, v) => set('notice', digits(v))} validated={errors.notice ? 'error' : 'default'} />
          </Narrow>
          {errors.notice && fieldError(errors.notice, 'notice')}
        </FormGroup>
        <FormGroup fieldId="group-protect-new">
          <Checkbox id="group-protect-new" label={t('group.protectNew')} description={t('group.protectNewHelp')} isChecked={s.protectNew} onChange={(_e, v) => set('protectNew', v)} />
        </FormGroup>
      </FormSection>

      <FormSection title={t('group.sectionHealth')}>
        <FormGroup label={t('group.healthCheck')} fieldId="group-health" role="radiogroup">
          <Radio id="group-health-ovirt" name="group-health" label={t('group.healthCheckOvirt')} description={t('group.healthCheckOvirtHelp')} isChecked={s.healthCheck === 'ovirt'} onChange={() => set('healthCheck', 'ovirt')} />
          <Radio id="group-health-lb" name="group-health" label={t('group.healthCheckLb')} description={t('group.healthCheckLbHelp')} isChecked={s.healthCheck === 'lb'} onChange={() => set('healthCheck', 'lb')} />
        </FormGroup>
        <FormGroup label={t('group.graceLabel')} help={t('group.graceHelp')} fieldId="group-grace" isRequired>
          <Narrow>
            <TextInput id="group-grace" value={s.grace} onChange={(_e, v) => set('grace', digits(v))} validated={errors.grace ? 'error' : 'default'} />
          </Narrow>
          {errors.grace && fieldError(errors.grace, 'grace')}
        </FormGroup>
        {isNew && (
          <FormGroup fieldId="group-keep-unhealthy">
            <Checkbox id="group-keep-unhealthy" label={t('group.keepUnhealthy')} description={t('group.keepUnhealthyHelp')} isChecked={s.keepUnhealthy} onChange={(_e, v) => set('keepUnhealthy', v)} />
          </FormGroup>
        )}
        {s.keepUnhealthy && (
          <FormGroup label={t('processes.reason')} help={t('processes.reasonHelp')} fieldId="group-keep-reason">
            <TextInput id="group-keep-reason" value={s.keepReason} onChange={(_e, v) => set('keepReason', v)} maxLength={REASON_MAX} />
          </FormGroup>
        )}
        <FormGroup fieldId="group-maintenance">
          <Checkbox id="group-maintenance" label={t('group.maintenanceOn')} description={t('group.maintenanceHelp')} isChecked={s.maintenance} onChange={(_e, v) => set('maintenance', v)} />
        </FormGroup>
        {s.maintenance && (
          <>
            <FormGroup label={t('group.minHealthy')} fieldId="group-min-healthy" isRequired>
              <Narrow>
                <TextInput id="group-min-healthy" value={s.minHealthy} onChange={(_e, v) => set('minHealthy', digits(v))} validated={errors.maintenance ? 'error' : 'default'} />
              </Narrow>
            </FormGroup>
            <FormGroup label={t('group.maxHealthy')} help={errors.maintenance ? undefined : maintenanceText({ instance_maintenance_policy: policy }, t)} fieldId="group-max-healthy" isRequired>
              <Narrow>
                <TextInput id="group-max-healthy" value={s.maxHealthy} onChange={(_e, v) => set('maxHealthy', digits(v))} validated={errors.maintenance ? 'error' : 'default'} />
              </Narrow>
              {errors.maintenance && fieldError(errors.maintenance, 'maintenance')}
            </FormGroup>
          </>
        )}
        <FormGroup fieldId="group-lifetime">
          <Checkbox id="group-lifetime" label={t('group.lifetimeOn')} description={t('group.lifetimeHelp')} isChecked={s.lifetime} onChange={(_e, v) => set('lifetime', v)} />
        </FormGroup>
        {s.lifetime && (
          <FormGroup label={t('group.lifetimeLabel')} help={t('group.lifetimeDaysHelp')} fieldId="group-lifetime-days" isRequired>
            <Narrow>
              <TextInput id="group-lifetime-days" value={s.lifetimeDays} onChange={(_e, v) => set('lifetimeDays', digits(v))} validated={errors.lifetime ? 'error' : 'default'} />
            </Narrow>
            {errors.lifetime && fieldError(errors.lifetime, 'lifetime')}
          </FormGroup>
        )}
      </FormSection>

      <FormSection title={t('group.sectionVm')}>
        <FormGroup fieldId="group-soft">
          <Checkbox id="group-soft" label={t('group.softScaleDown')} description={t('group.softScaleDownHelp')} isChecked={s.softScaleDown} onChange={(_e, v) => set('softScaleDown', v)} />
        </FormGroup>
        <FormGroup label={t('group.tags')} help={t('group.tagsHelp')} fieldId="group-tags" role="group">
          <TagsEditor id="tag" rows={s.tags} onChange={(rows) => set('tags', rows)} errorRow={tagError?.row} />
          {errors.tags && fieldError(errors.tags, 'tags')}
        </FormGroup>
      </FormSection>
    </FormModal>
  );
}
