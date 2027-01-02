// Instance refresh of a group, like AWS: the instances are replaced in batches
// (bounded by the minimum and maximum healthy percentage) with the launch
// template version the group launches; a desired configuration is set on the
// group when the refresh starts and a rollback restores the previous one.
// Above it the refresh selected in the history, or the active one; below the
// history. A group has at most one active refresh.
import {
  Alert,
  Button,
  FormSection,
  FormSelect,
  FormSelectOption,
  Progress,
  ProgressMeasureLocation,
  ProgressSize,
  ProgressVariant,
  Stack,
  StackItem,
  TextInput,
  Title,
} from '@patternfly/react-core';
import { useState, type ReactNode } from 'react';
import type { DesiredConfiguration, Group, InstanceRefresh, InstanceRefreshCreate, LaunchTemplate, ProtectedInstances, RefreshStatus } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useLaunchTemplates, useRefreshes } from '../../app/data';
import { formatTime, isRefreshActive, LATEST_VERSION, refLabel } from '../../app/format';
import { isManaged, usable } from '../../app/managed';
import { Mono, Muted, Tag, YesNo } from '../../components/Bits';
import { Fields } from '../../components/Details';
import { FormModal } from '../../components/Dialogs';
import { NamedText } from '../../components/External';
import { Checkbox, FormGroup, Radio } from '../../components/Help';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT, type T } from '../../i18n';
import { LaunchVersionSelect } from './GroupDialog';
import { useGroupContext } from './groupCtx';
import { duration } from './Hooks';
import { digits, fieldError, isInt, Narrow } from './fields';

const STATUS_COLOR: Record<RefreshStatus, 'blue' | 'green' | 'red' | 'grey' | 'orange' | 'gold'> = {
  Pending: 'grey',
  InProgress: 'blue',
  Cancelling: 'orange',
  Cancelled: 'grey',
  Successful: 'green',
  Failed: 'red',
  RollbackInProgress: 'orange',
  RollbackSuccessful: 'gold',
  RollbackFailed: 'red',
};

/** The AWS status names, untranslated like the lifecycle states. */
export function RefreshStatusLabel({ status }: { status: RefreshStatus }) {
  return (
    <span data-refresh-status={status}>
      <Tag color={STATUS_COLOR[status]}>{status}</Tag>
    </span>
  );
}

/** Cancel and rollback: a refresh that has not started its replacements or is replacing. */
const changeable = (r: InstanceRefresh | undefined) => !!r && (r.status === 'Pending' || r.status === 'InProgress');

/** "web-frontend · Version 3", or "the configuration of the group" without one. */
export function configText(cfg: DesiredConfiguration | null | undefined, ltById: Map<string, LaunchTemplate>, t: T): string {
  if (!cfg) return t('refresh.groupConfig');
  const lt = ltById.get(cfg.launch_template_id);
  return `${lt?.name ?? cfg.launch_template_id} · ${refLabel(lt, cfg.launch_template_version ?? undefined, t)}`;
}

export function RefreshProgress({ refresh, testId }: { refresh: InstanceRefresh; testId?: string }) {
  const { t } = useT();
  const variant = refresh.status === 'Successful' ? ProgressVariant.success : refresh.status.endsWith('Failed') ? ProgressVariant.danger : undefined;
  return (
    <div style={{ minWidth: 160 }} data-testid={testId}>
      <Progress
        value={refresh.percentage_complete}
        size={ProgressSize.sm}
        measureLocation={ProgressMeasureLocation.outside}
        variant={variant}
        aria-label={t('refresh.progress')}
      />
    </div>
  );
}

function checkpointsText(r: InstanceRefresh, t: T): string {
  const c = r.preferences.checkpoint_percentages;
  if (!c?.length) return t('refresh.noCheckpoints');
  return t('refresh.checkpointsValue', { list: c.map((x) => `${x} %`).join(', '), delay: duration(r.preferences.checkpoint_delay, t) });
}

function protectedText(mode: ProtectedInstances, t: T): string {
  return t(mode === 'Refresh' ? 'refresh.protectedRefresh' : mode === 'Wait' ? 'refresh.protectedWait' : 'refresh.protectedIgnore');
}

function RefreshDetails({ refresh, ltById }: { refresh: InstanceRefresh; ltById: Map<string, LaunchTemplate> }) {
  const { t } = useT();
  const p = refresh.preferences;
  const how = p.max_healthy_percentage > 100 ? t('group.maintenanceLaunchFirst') : t('refresh.terminateFirst');
  return (
    <div data-testid="refresh-details">
      <Fields
        items={[
          [t('common.status'), <span key="st"><RefreshStatusLabel status={refresh.status} /> {refresh.status_reason && <span data-testid="refresh-reason"><NamedText text={refresh.status_reason} /></span>}</span>],
          [
            t('refresh.progress'),
            <span key="pr">
              <RefreshProgress refresh={refresh} testId="refresh-progress" />
              <Muted>{t('refresh.toReplace', { n: refresh.instances_to_update })}</Muted>
            </span>,
          ],
          [t('refresh.desired'), <span key="d" data-testid="refresh-desired">{configText(refresh.desired_configuration, ltById, t)}</span>],
          [t('refresh.rollbackConfig'), refresh.rollback_configuration ? <span key="r" data-testid="refresh-rollback-config">{configText(refresh.rollback_configuration, ltById, t)}</span> : <Muted key="r">—</Muted>],
          [t('refresh.started'), refresh.start_time ? formatTime(refresh.start_time) : <Muted key="s">{t('refresh.notStarted')}</Muted>],
          [t('refresh.ended'), refresh.end_time ? formatTime(refresh.end_time) : <Muted key="e">—</Muted>],
          ...(refresh.checkpoint_until ? [[t('refresh.checkpointUntil'), <span key="cp" data-testid="refresh-checkpoint">{formatTime(refresh.checkpoint_until)}</span>] as [string, ReactNode]] : []),
          [t('common.id'), <Mono key="id">{refresh.id}</Mono>],
          [t('refresh.healthy'), <span key="h" data-testid="refresh-healthy">{t('group.maintenanceValue', { min: p.min_healthy_percentage, max: p.max_healthy_percentage, how })}</span>],
          [t('refresh.warmup'), duration(p.instance_warmup, t)],
          [t('refresh.skipMatching'), <YesNo key="sm" value={p.skip_matching} />],
          [t('refresh.checkpoints'), <span key="c" data-testid="refresh-checkpoints">{checkpointsText(refresh, t)}</span>],
          [t('refresh.autoRollback'), <YesNo key="ar" value={p.auto_rollback} />],
          [t('refresh.protected'), protectedText(p.scale_in_protected_instances, t)],
          [t('common.createdAt'), formatTime(refresh.created_at)],
        ]}
      />
    </div>
  );
}

export function RefreshTab({ group }: { group: Group }) {
  const { t } = useT();
  const api = useApi();
  const refreshes = useRefreshes(group.id);
  const managed = isManaged(group);
  const { launchTemplateById } = useGroupContext();
  const [selectedId, setSelectedId] = useState<string>();
  const [dialog, setDialog] = useState<{ kind: 'start' } | { kind: 'cancel' | 'rollback'; refresh: InstanceRefresh } | null>(null);
  const active = refreshes.data?.find(isRefreshActive);
  const selected = refreshes.data?.find((r) => r.id === selectedId);
  const shown = selected ?? active;
  const target = selected ?? active;

  const act = useApiMutation(
    async ({ kind, refresh }: { kind: 'cancel' | 'rollback'; refresh: InstanceRefresh }) => {
      const path = { params: { path: { refresh_id: refresh.id } } };
      if (kind === 'cancel') return (await api.asg.POST('/v2/instance-refreshes/{refresh_id}/cancel', path)).data!;
      return (await api.asg.POST('/v2/instance-refreshes/{refresh_id}/rollback', path)).data!;
    },
    { invalidate: [keys.refreshes, keys.groups, keys.instances], success: (a) => t(a.kind === 'cancel' ? 'refresh.cancelled' : 'refresh.rollingBack') },
  );

  const columns: Column<InstanceRefresh>[] = [
    { key: 'status', title: t('common.status'), render: (r) => <RefreshStatusLabel status={r.status} />, sort: (r) => r.status, nowrap: true },
    { key: 'progress', title: t('refresh.progress'), render: (r) => <RefreshProgress refresh={r} />, sort: (r) => r.percentage_complete },
    { key: 'desired', title: t('refresh.desired'), render: (r) => configText(r.desired_configuration, launchTemplateById, t) },
    { key: 'reason', title: t('refresh.reason'), render: (r) => (r.status_reason ? <NamedText text={r.status_reason} /> : <Muted>—</Muted>) },
    { key: 'created', title: t('common.createdAt'), render: (r) => formatTime(r.created_at), sort: (r) => r.created_at, nowrap: true },
    { key: 'ended', title: t('refresh.ended'), render: (r) => (r.end_time ? formatTime(r.end_time) : <Muted>—</Muted>), sort: (r) => r.end_time ?? '9999', nowrap: true },
  ];

  return (
    <>
      <Stack hasGutter>
        {shown && (
          <StackItem>
            <Title headingLevel="h3" size="md" style={{ marginBottom: 8 }} data-testid="refresh-title">
              {isRefreshActive(shown) ? t('refresh.activeTitle') : t('refresh.selectedTitle', { time: formatTime(shown.created_at) })}
            </Title>
            <RefreshDetails refresh={shown} ltById={launchTemplateById} />
          </StackItem>
        )}
        {!active && !refreshes.isLoading && refreshes.data && refreshes.data.length > 0 && !selected && (
          <StackItem>
            <Alert variant="info" isInline isPlain title={t('refresh.noneActive')} data-testid="refresh-none-active" />
          </StackItem>
        )}
        <StackItem>
          <ResourceList
            id="refreshes"
            compact
            rows={refreshes.data}
            rowId={(r) => r.id}
            columns={columns}
            isLoading={refreshes.isLoading}
            error={refreshes.error}
            onRetry={() => refreshes.refetch()}
            onRefresh={() => refreshes.refetch()}
            onSelect={(r) => setSelectedId(r?.id)}
            emptyTitle={t('refresh.empty')}
            emptyBody={t('refresh.emptyBody')}
            defaultSort={{ key: 'created', dir: 'desc' }}
            actions={() => (
              <>
                <Button variant="secondary" isDisabled={!!active || group.marked_for_deletion || managed} onClick={() => setDialog({ kind: 'start' })} data-testid="refresh-start">
                  {t('refresh.start')}
                </Button>
                <Button variant="secondary" isDisabled={!changeable(target) || managed} onClick={() => target && setDialog({ kind: 'cancel', refresh: target })} data-testid="refresh-cancel">
                  {t('refresh.cancel')}
                </Button>
                <Button
                  variant="secondary"
                  isDisabled={!changeable(target) || !target?.rollback_configuration || managed}
                  onClick={() => target && setDialog({ kind: 'rollback', refresh: target })}
                  data-testid="refresh-rollback"
                >
                  {t('refresh.rollback')}
                </Button>
              </>
            )}
          />
        </StackItem>
      </Stack>
      {dialog?.kind === 'start' && <StartRefreshDialog group={group} onClose={() => setDialog(null)} />}
      {dialog && dialog.kind !== 'start' && (
        <FormModal
          id={`refresh-${dialog.kind}`}
          title={t(dialog.kind === 'cancel' ? 'refresh.cancelTitle' : 'refresh.rollbackTitle')}
          isOpen
          onClose={() => setDialog(null)}
          onSubmit={() => act.mutateAsync(dialog)}
          submitLabel={t(dialog.kind === 'cancel' ? 'refresh.cancel' : 'refresh.rollback')}
          variant="small"
        >
          <p data-testid="refresh-confirm-text">
            {dialog.kind === 'cancel'
              ? t('refresh.cancelBody')
              : t('refresh.rollbackBody', { config: configText(dialog.refresh.rollback_configuration, launchTemplateById, t) })}
          </p>
        </FormModal>
      )}
    </>
  );
}

/** Checkpoints as typed ("20, 50, 100"): ascending whole numbers 1..100, the last 100; empty: none. */
export function parseCheckpoints(text: string): number[] | null | 'invalid' {
  const parts = text
    .split(/[,\s]+/)
    .map((x) => x.replace(/%$/, ''))
    .filter(Boolean);
  if (!parts.length) return null;
  if (!parts.every(isInt)) return 'invalid';
  const list = parts.map(Number);
  if (list.some((x) => x < 1 || x > 100) || list.some((x, i) => i > 0 && x <= list[i - 1]) || list[list.length - 1] !== 100) return 'invalid';
  return list;
}

function StartRefreshDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const launchTemplates = useLaunchTemplates();
  const policy = group.instance_maintenance_policy;
  const [change, setChange] = useState(false);
  const [ltId, setLtId] = useState(group.launch_template_id);
  const [ltVersion, setLtVersion] = useState<string>(LATEST_VERSION);
  const [minHealthy, setMinHealthy] = useState(String(policy?.min_healthy_percentage ?? 90));
  const [maxHealthy, setMaxHealthy] = useState(String(policy?.max_healthy_percentage ?? 100));
  const [warmup, setWarmup] = useState(String(group.health_check_grace_period ?? 300));
  const [skip, setSkip] = useState(false);
  const [checkpoints, setCheckpoints] = useState('');
  const [delay, setDelay] = useState('3600');
  const [autoRollback, setAutoRollback] = useState(false);
  const [protectedMode, setProtectedMode] = useState<ProtectedInstances>('Ignore');
  const lt = launchTemplates.data?.find((x) => x.id === ltId);
  const groupLt = launchTemplates.data?.find((x) => x.id === group.launch_template_id);

  const min = Number(minHealthy);
  const max = Number(maxHealthy);
  const cps = parseCheckpoints(checkpoints);
  const errors = {
    healthy:
      !isInt(minHealthy) || min > 100
        ? t('group.minHealthyRange')
        : !isInt(maxHealthy) || max < 100 || max > 200
          ? t('group.maxHealthyRange')
          : min === 100 && max === 100
            ? t('group.maintenanceBoth100')
            : max - min > 100
              ? t('group.maintenanceSpread')
              : undefined,
    warmup: !isInt(warmup) || Number(warmup) > 7200 ? t('refresh.warmupRange') : undefined,
    checkpoints: cps === 'invalid' ? t('refresh.checkpointsInvalid') : undefined,
    delay: !isInt(delay) || Number(delay) > 172800 ? t('refresh.checkpointDelayRange') : undefined,
    lt: change && !ltId ? t('group.chooseLaunchTemplate') : undefined,
  };
  const valid = !Object.values(errors).some(Boolean);

  const start = useApiMutation(
    async () => {
      const body: InstanceRefreshCreate = {
        preferences: {
          min_healthy_percentage: min,
          max_healthy_percentage: max,
          instance_warmup: Number(warmup),
          skip_matching: skip,
          checkpoint_percentages: cps === 'invalid' ? null : cps,
          checkpoint_delay: Number(delay),
          auto_rollback: change && autoRollback,
          scale_in_protected_instances: protectedMode,
        },
      };
      if (change) body.desired_configuration = { launch_template_id: ltId, launch_template_version: ltVersion };
      return (await api.asg.POST('/v2/groups/{group_id}/instance-refreshes', { params: { path: { group_id: group.id } }, body })).data!;
    },
    { invalidate: [keys.refreshes, keys.groups, keys.instances], success: () => t('refresh.startedToast', { name: group.name }) },
  );

  return (
    <FormModal id="refresh" title={t('refresh.startTitle', { name: group.name })} isOpen onClose={onClose} onSubmit={() => start.mutateAsync(undefined)} canSubmit={valid} submitLabel={t('refresh.startOk')} variant="large">
      <FormSection title={t('refresh.sectionConfig')}>
        <FormGroup fieldId="refresh-change">
          <Checkbox
            id="refresh-change"
            label={t('refresh.changeConfig')}
            description={change ? t('refresh.changeConfigHelp') : t('refresh.keepConfigHelp', { config: configText({ launch_template_id: group.launch_template_id, launch_template_version: group.launch_template_version }, new Map(groupLt ? [[groupLt.id, groupLt]] : []), t) })}
            isChecked={change}
            onChange={(_e, v) => setChange(v)}
          />
        </FormGroup>
        {change && (
          <>
            <FormGroup label={t('group.launchTemplate')} fieldId="refresh-lt" isRequired>
              <FormSelect
                id="refresh-lt"
                value={ltId}
                onChange={(_e, v) => {
                  setLtId(v);
                  setLtVersion(LATEST_VERSION);
                }}
              >
                {usable(launchTemplates.data, group.launch_template_id).map((x) => (
                  <FormSelectOption key={x.id} value={x.id} label={x.description ? `${x.name} — ${x.description}` : x.name} />
                ))}
              </FormSelect>
            </FormGroup>
            <FormGroup label={t('group.launchVersion')} fieldId="refresh-version" isRequired>
              <Narrow width={420}>
                <LaunchVersionSelect id="refresh-version" lt={lt} ltId={ltId} value={ltVersion} onChange={setLtVersion} />
              </Narrow>
            </FormGroup>
          </>
        )}
        <FormGroup fieldId="refresh-skip">
          <Checkbox id="refresh-skip" label={t('refresh.skipMatching')} description={t('refresh.skipMatchingHelp')} isChecked={skip} onChange={(_e, v) => setSkip(v)} />
        </FormGroup>
      </FormSection>

      <FormSection title={t('refresh.sectionBatches')}>
        <FormGroup label={t('group.minHealthy')} fieldId="refresh-min-healthy" isRequired>
          <Narrow>
            <TextInput id="refresh-min-healthy" value={minHealthy} onChange={(_e, v) => setMinHealthy(digits(v))} validated={errors.healthy ? 'error' : 'default'} />
          </Narrow>
        </FormGroup>
        <FormGroup
          label={t('group.maxHealthy')}
          help={
            errors.healthy
              ? undefined
              : `${max > 100 ? t('refresh.launchFirstPreview', { max }) : t('refresh.terminateFirstPreview', { min })} ${t(policy ? 'refresh.healthyFromPolicy' : 'refresh.healthyDefault')}`
          }
          fieldId="refresh-max-healthy"
          isRequired
        >
          <Narrow>
            <TextInput id="refresh-max-healthy" value={maxHealthy} onChange={(_e, v) => setMaxHealthy(digits(v))} validated={errors.healthy ? 'error' : 'default'} />
          </Narrow>
          {errors.healthy && fieldError(errors.healthy, 'healthy')}
        </FormGroup>
        <FormGroup label={t('refresh.warmupLabel')} help={t('refresh.warmupHelp')} fieldId="refresh-warmup" isRequired>
          <Narrow>
            <TextInput id="refresh-warmup" value={warmup} onChange={(_e, v) => setWarmup(digits(v))} validated={errors.warmup ? 'error' : 'default'} />
          </Narrow>
          {errors.warmup && fieldError(errors.warmup, 'warmup')}
        </FormGroup>
        <FormGroup label={t('refresh.checkpointsLabel')} help={t('refresh.checkpointsHelp')} fieldId="refresh-checkpoints">
          <Narrow width={260}>
            <TextInput id="refresh-checkpoints" value={checkpoints} onChange={(_e, v) => setCheckpoints(v)} placeholder="20, 50, 100" validated={errors.checkpoints ? 'error' : 'default'} />
          </Narrow>
          {errors.checkpoints && fieldError(errors.checkpoints, 'checkpoints')}
        </FormGroup>
        {Array.isArray(cps) && (
          <FormGroup label={t('refresh.checkpointDelayLabel')} help={t('refresh.checkpointDelayHelp', { delay: duration(Number(delay) || 0, t) })} fieldId="refresh-delay" isRequired>
            <Narrow>
              <TextInput id="refresh-delay" value={delay} onChange={(_e, v) => setDelay(digits(v))} validated={errors.delay ? 'error' : 'default'} />
            </Narrow>
            {errors.delay && fieldError(errors.delay, 'delay')}
          </FormGroup>
        )}
      </FormSection>

      <FormSection title={t('refresh.sectionSafety')}>
        <FormGroup fieldId="refresh-auto-rollback">
          <Checkbox
            id="refresh-auto-rollback"
            label={t('refresh.autoRollbackOn')}
            description={change ? t('refresh.autoRollbackHelp') : t('refresh.autoRollbackNeedsConfig')}
            isChecked={change && autoRollback}
            isDisabled={!change}
            onChange={(_e, v) => setAutoRollback(v)}
          />
        </FormGroup>
        <FormGroup label={t('refresh.protected')} help={t('refresh.protectedHelp')} fieldId="refresh-protected" role="radiogroup">
          {(['Ignore', 'Wait', 'Refresh'] as const).map((mode) => (
            <Radio key={mode} id={`refresh-protected-${mode.toLowerCase()}`} name="refresh-protected" label={protectedText(mode, t)} isChecked={protectedMode === mode} onChange={() => setProtectedMode(mode)} />
          ))}
        </FormGroup>
      </FormSection>
    </FormModal>
  );
}
