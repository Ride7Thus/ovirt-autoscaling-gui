// What can be done with one instance besides Terminate:
//   Detach (POST .../detach, like AWS DetachInstances): the VM keeps running
//     in oVirt but leaves the group; only an instance in service
//   Scale-in protection (POST .../set-protection, like AWS SetInstanceProtection)
//   Complete lifecycle action (POST .../complete-lifecycle-action, like AWS
//     CompleteLifecycleAction by instance id) for an instance waiting for hooks,
//     and Extend (POST .../record-lifecycle-action-heartbeat) of its wait
//   Set health (POST .../set-health, like AWS SetInstanceHealth): Unhealthy
//     replaces the instance by the maintenance policy of its group
//   Enter / exit standby (like AWS EnterStandby / ExitStandby)
// The toolbar is shared by the instance lists and the instance page.
import { Alert, Button, FormSelect, FormSelectOption } from '@patternfly/react-core';
import { useState } from 'react';
import { isLeaving, isServing, lifecycleState, type Group, type HealthStatus, type Instance, type LifecycleAction, type LifecycleResult } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, nameOf, useApiMutation, useInstanceActions } from '../../app/data';
import { formatTime } from '../../app/format';
import { isManaged } from '../../app/managed';
import { Muted, Tag } from '../../components/Bits';
import { FormModal } from '../../components/Dialogs';
import { NamedText } from '../../components/External';
import { Checkbox, FormGroup, Radio } from '../../components/Help';
import { useNotify } from '../../components/Notifications';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT, type T } from '../../i18n';
import type { MessageKey } from '../../i18n/en';
import { Narrow } from '../groups/fields';
import { suspension } from '../groups/Processes';
import type { InstanceCtx } from './instanceColumns';
import { TerminateDialog } from './TerminateDialog';

type Dialog = 'terminate' | 'detach' | 'protection' | 'health' | 'standby';

/** Terminate, Detach, Scale-in protection, Set health and Standby for the selected instance, and their dialogs. */
export function InstanceToolbar({ instance, ctx }: { instance: Instance | undefined; ctx: InstanceCtx }) {
  const { t } = useT();
  const [dialog, setDialog] = useState<{ kind: Dialog; instance: Instance } | null>(null);
  const i = instance;
  const state = i ? lifecycleState(i) : undefined;
  const inGroup = !!i?.autoscaling_group_id;
  const group = (x: Instance) => (x.autoscaling_group_id ? ctx.groups.get(x.autoscaling_group_id) : undefined);
  const open = (kind: Dialog) => i && setDialog({ kind, instance: i });
  const name = (x: Instance) => nameOf(x, ctx.vms, ctx.groups);
  // only the service that manages the group changes its instances
  const managed = !!i && isManaged(group(i));
  // Healthy takes an Unhealthy mark back while the instance is still in service
  const health = !!i && inGroup && isServing(i) && !managed;
  return (
    <>
      <Button variant="secondary" isDisabled={!i || isLeaving(i) || managed} onClick={() => open('terminate')} data-testid="action-terminate">
        {t('instance.terminate')}
      </Button>
      <Button variant="secondary" isDisabled={!i || state !== 'InService' || !inGroup || managed} onClick={() => open('detach')} data-testid="action-detach">
        {t('instance.detach')}
      </Button>
      <Button variant="secondary" isDisabled={!i || !inGroup || isLeaving(i) || managed} onClick={() => open('protection')} data-testid="action-protection">
        {t('instance.protection')}
      </Button>
      <Button variant="secondary" isDisabled={!health} onClick={() => open('health')} data-testid="action-health">
        {t('health.set')}
      </Button>
      <Button variant="secondary" isDisabled={!i || !inGroup || (state !== 'InService' && state !== 'Standby') || managed} onClick={() => open('standby')} data-testid="action-standby">
        {state === 'Standby' ? t('standby.exit') : t('standby.enter')}
      </Button>
      {dialog?.kind === 'terminate' && <TerminateDialog instance={dialog.instance} name={name(dialog.instance)} group={group(dialog.instance)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'detach' && <DetachDialog instance={dialog.instance} name={name(dialog.instance)} group={group(dialog.instance)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'protection' && <ProtectionDialog instance={dialog.instance} name={name(dialog.instance)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'health' && <HealthDialog instance={dialog.instance} name={name(dialog.instance)} group={group(dialog.instance)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'standby' &&
        (lifecycleState(dialog.instance) === 'Standby' ? (
          <ExitStandbyDialog instance={dialog.instance} name={name(dialog.instance)} group={group(dialog.instance)} onClose={() => setDialog(null)} />
        ) : (
          <EnterStandbyDialog instance={dialog.instance} name={name(dialog.instance)} group={group(dialog.instance)} onClose={() => setDialog(null)} />
        ))}
    </>
  );
}

/**
 * How the group replaces an unhealthy instance, by its instance maintenance policy:
 * a replacement first above 100 % maximum, else the instance is terminated first.
 */
export function replacementText(group: Group | undefined, t: T): string {
  const p = group?.instance_maintenance_policy;
  if (!p) return t('health.replaceTerminateFirst');
  return p.max_healthy_percentage > 100
    ? t('health.replaceLaunchFirst', { max: p.max_healthy_percentage })
    : t('health.replaceTerminateFirstMin', { min: p.min_healthy_percentage });
}

function HealthDialog({ instance, name, group, onClose }: { instance: Instance; name: string; group?: Group; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const unhealthy = instance.health_status === 'Unhealthy';
  const [status, setStatus] = useState<HealthStatus>(unhealthy ? 'Healthy' : 'Unhealthy');
  const [grace, setGrace] = useState(true);
  const kept = !!suspension(group, 'ReplaceUnhealthy');
  const save = useApiMutation(
    async () =>
      (
        await api.asg.POST('/v2/instances/{vm_id}/set-health', {
          params: { path: { vm_id: instance.instance_id } },
          body: { health_status: status, should_respect_grace_period: grace },
        })
      ).data!,
    { invalidate: [keys.instances, keys.activities], success: () => t(status !== 'Unhealthy' ? 'health.setHealthy' : kept ? 'health.setUnhealthyKept' : 'health.setUnhealthy', { name }) },
  );
  return (
    <FormModal
      id="health"
      title={t('health.title', { name })}
      isOpen
      onClose={onClose}
      onSubmit={() => save.mutateAsync(undefined)}
      canSubmit={status !== (instance.health_status ?? 'Healthy')}
      submitLabel={t('health.set')}
    >
      {unhealthy && <Alert variant="warning" isInline isPlain title={<NamedText text={t('health.nowUnhealthy', { reason: instance.health_status_reason ?? '—' })} />} data-testid="health-now" />}
      <FormGroup label={t('health.status')} fieldId="health-status" role="radiogroup">
        <Radio id="health-unhealthy" name="health-status" label={t('health.markUnhealthy')} description={replacementText(group, t)} isChecked={status === 'Unhealthy'} onChange={() => setStatus('Unhealthy')} />
        <Radio id="health-healthy" name="health-status" label={t('health.markHealthy')} description={t('health.markHealthyHelp')} isChecked={status === 'Healthy'} onChange={() => setStatus('Healthy')} />
      </FormGroup>
      {status === 'Unhealthy' && (
        <FormGroup fieldId="health-grace">
          <Checkbox
            id="health-grace"
            label={t('health.respectGrace')}
            description={t('health.respectGraceHelp', { n: group?.health_check_grace_period ?? 300 })}
            isChecked={grace}
            onChange={(_e, v) => setGrace(v)}
          />
        </FormGroup>
      )}
      {status === 'Unhealthy' && kept && <Alert variant="info" isInline isPlain title={t('health.suspendedNow')} data-testid="health-suspended" />}
      {status === 'Unhealthy' && instance.protected_from_scale_in && <Alert variant="info" isInline isPlain title={t('health.protectedToo')} />}
    </FormModal>
  );
}

function EnterStandbyDialog({ instance, name, group, onClose }: { instance: Instance; name: string; group?: Group; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const [decrement, setDecrement] = useState(false);
  const atMin = !!group && group.desired_capacity <= group.min_size;
  const enter = useApiMutation(
    async () =>
      (await api.asg.POST('/v2/instances/{vm_id}/enter-standby', { params: { path: { vm_id: instance.instance_id } }, body: { decrement_desired_capacity: decrement } })).data!,
    { invalidate: [keys.instances, keys.groups, keys.activities, keys.loadBalancers], success: () => t('standby.entered', { name }) },
  );
  return (
    <FormModal id="standby" title={t('standby.enterTitle', { name })} isOpen onClose={onClose} onSubmit={() => enter.mutateAsync(undefined)} submitLabel={t('standby.enter')}>
      <Alert variant="info" isInline isPlain title={t('standby.enterHelp')} />
      <FormGroup fieldId="standby-decrement">
        <Checkbox
          id="standby-decrement"
          label={t('instance.decrement')}
          description={group ? t('instance.decrementHelp', { name: group.name, from: group.desired_capacity, to: group.desired_capacity - 1 }) : undefined}
          isChecked={decrement}
          onChange={(_e, v) => setDecrement(v)}
        />
      </FormGroup>
      {!decrement && <Alert variant="info" isInline isPlain title={t('instance.replacement')} data-testid="standby-replacement" />}
      {decrement && atMin && <Alert variant="warning" isInline isPlain title={t('instance.atMin', { min: group!.min_size })} data-testid="standby-at-min" />}
    </FormModal>
  );
}

function ExitStandbyDialog({ instance, name, group, onClose }: { instance: Instance; name: string; group?: Group; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const atMax = !!group && group.desired_capacity >= group.max_size;
  const exit = useApiMutation(async () => (await api.asg.POST('/v2/instances/{vm_id}/exit-standby', { params: { path: { vm_id: instance.instance_id } } })).data!, {
    invalidate: [keys.instances, keys.groups, keys.activities, keys.loadBalancers],
    success: () => t('standby.exited', { name }),
  });
  return (
    <FormModal id="standby" title={t('standby.exitTitle', { name })} isOpen onClose={onClose} onSubmit={() => exit.mutateAsync(undefined)} submitLabel={t('standby.exit')} variant="small">
      <Alert variant="info" isInline isPlain title={t('standby.exitHelp')} />
      {group && <p data-testid="standby-capacity">{t('instance.decrementHelp', { name: group.name, from: group.desired_capacity, to: group.desired_capacity + 1 })}</p>}
      {atMax && <Alert variant="warning" isInline isPlain title={t('standby.atMax', { max: group!.max_size })} data-testid="standby-at-max" />}
    </FormModal>
  );
}

function DetachDialog({ instance, name, group, onClose }: { instance: Instance; name: string; group?: Group; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const [decrement, setDecrement] = useState(false);
  const atMin = !!group && group.desired_capacity <= group.min_size;
  const detach = useApiMutation(
    async () => (await api.asg.POST('/v2/instances/{vm_id}/detach', { params: { path: { vm_id: instance.instance_id } }, body: { decrement_desired_capacity: decrement } })).data!,
    { invalidate: [keys.instances, keys.groups, keys.activities], success: () => t('instance.detached', { name, group: group?.name ?? '' }) },
  );
  return (
    <FormModal id="detach" title={t('instance.detachTitle', { name })} isOpen onClose={onClose} onSubmit={() => detach.mutateAsync(undefined)} submitLabel={t('instance.detach')}>
      <Alert variant="info" isInline isPlain title={t('instance.detachHelp', { group: group?.name ?? '' })} />
      <FormGroup fieldId="detach-decrement">
        <Checkbox
          id="detach-decrement"
          label={t('instance.decrement')}
          description={group ? t('instance.decrementHelp', { name: group.name, from: group.desired_capacity, to: group.desired_capacity - 1 }) : undefined}
          isChecked={decrement}
          onChange={(_e, v) => setDecrement(v)}
        />
      </FormGroup>
      {!decrement && <Alert variant="info" isInline isPlain title={t('instance.replacement')} data-testid="detach-replacement" />}
      {decrement && atMin && <Alert variant="warning" isInline isPlain title={t('instance.atMin', { min: group!.min_size })} data-testid="detach-at-min" />}
    </FormModal>
  );
}

function ProtectionDialog({ instance, name, onClose }: { instance: Instance; name: string; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const [on, setOn] = useState(!!instance.protected_from_scale_in);
  const save = useApiMutation(
    async () =>
      (await api.asg.POST('/v2/instances/{vm_id}/set-protection', { params: { path: { vm_id: instance.instance_id } }, body: { protected_from_scale_in: on } })).data!,
    { invalidate: [keys.instances], success: () => t(on ? 'instance.protectedOn' : 'instance.protectedOff', { name }) },
  );
  return (
    <FormModal id="protection" title={t('instance.protectionTitle', { name })} isOpen onClose={onClose} onSubmit={() => save.mutateAsync(undefined)} canSubmit={on !== !!instance.protected_from_scale_in} variant="small">
      <FormGroup fieldId="protection-on">
        <Checkbox id="protection-on" label={t('instance.protect')} description={t('instance.protectedHelp')} isChecked={on} onChange={(_e, v) => setOn(v)} />
      </FormGroup>
    </FormModal>
  );
}

function CompleteActionDialog({ instance, name, onClose }: { instance: Instance; name: string; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const actions = useInstanceActions(instance.instance_id);
  const waiting = (actions.data ?? []).filter((a) => !a.result);
  const [hook, setHook] = useState('');
  const [result, setResult] = useState<LifecycleResult>('CONTINUE');
  const chosen = hook || waiting[0]?.lifecycle_hook_name || '';
  const launching = waiting.some((a) => a.transition === 'autoscaling:EC2_INSTANCE_LAUNCHING');
  const complete = useApiMutation(
    async () =>
      (
        await api.asg.POST('/v2/instances/{vm_id}/complete-lifecycle-action', {
          params: { path: { vm_id: instance.instance_id } },
          body: { result, lifecycle_hook_name: chosen || null },
        })
      ).data!,
    { invalidate: [keys.instances, keys.actions, keys.activities], success: (_a, done) => t('action.completed', { hook: done.lifecycle_hook_name, result: done.result ?? result, name }) },
  );
  return (
    <FormModal id="complete-action" title={t('action.completeTitle', { name })} isOpen onClose={onClose} onSubmit={() => complete.mutateAsync(undefined)} canSubmit={!!chosen} submitLabel={t('action.complete')}>
      <FormGroup label={t('action.hook')} help={waiting.length > 1 && t('action.severalHelp', { n: waiting.length })} fieldId="complete-hook" isRequired>
        <Narrow width={320}>
          <FormSelect id="complete-hook" value={chosen} onChange={(_e, v) => setHook(v)} isDisabled={waiting.length < 2}>
            {!waiting.length && <FormSelectOption value="" label={actions.isLoading ? t('common.loading') : t('action.noneOpen')} isPlaceholder isDisabled />}
            {waiting.map((a) => (
              <FormSelectOption key={a.lifecycle_hook_name} value={a.lifecycle_hook_name} label={a.lifecycle_hook_name} />
            ))}
          </FormSelect>
        </Narrow>
      </FormGroup>
      <FormGroup label={t('action.result')} fieldId="complete-result" role="radiogroup">
        <Radio id="complete-continue" name="complete-result" label="CONTINUE" description={t(launching ? 'action.continueLaunch' : 'action.continueTerminate')} isChecked={result === 'CONTINUE'} onChange={() => setResult('CONTINUE')} />
        <Radio id="complete-abandon" name="complete-result" label="ABANDON" description={t(launching ? 'action.abandonLaunch' : 'action.abandonTerminate')} isChecked={result === 'ABANDON'} onChange={() => setResult('ABANDON')} />
      </FormGroup>
    </FormModal>
  );
}

export function transitionLabel(transition: string, t: T): string {
  return t(transition === 'autoscaling:EC2_INSTANCE_LAUNCHING' ? 'hook.launching' : 'hook.terminating');
}

/** Who completed an action (completed_by of the service). */
const COMPLETED_BY: Record<string, MessageKey> = {
  api: 'action.byApi',
  timeout: 'action.byTimeout',
  'hook deleted': 'action.byHookDeleted',
  terminated: 'action.byTerminated',
  cancelled: 'action.byCancelled',
};

function ActionResult({ a, t }: { a: LifecycleAction; t: T }) {
  if (!a.result) return <Tag color="blue">{t('action.waiting')}</Tag>;
  const by = a.completed_by ? (COMPLETED_BY[a.completed_by] ? t(COMPLETED_BY[a.completed_by]) : a.completed_by) : null;
  return (
    <span className="asg-state">
      <Tag color={a.result === 'CONTINUE' ? 'green' : 'red'}>{a.result}</Tag>
      {by && <Muted>{by}</Muted>}
    </span>
  );
}

/** Lifecycle actions of an instance: which hooks it waits for, and how the others ended. */
export function InstanceActionsTab({ instance, name, managed }: { instance: Instance; name: string; managed: boolean }) {
  const { t } = useT();
  const api = useApi();
  const notify = useNotify();
  const actions = useInstanceActions(instance.instance_id);
  const [complete, setComplete] = useState(false);
  const state = lifecycleState(instance);
  const open = (actions.data ?? []).filter((a) => !a.result);
  const waiting = open.length > 0;
  // the selected open action, or the only one
  const toExtend = (selected: LifecycleAction | undefined) => (selected && !selected.result ? selected : open.length === 1 ? open[0] : undefined);
  const heartbeat = useApiMutation(
    async (a: LifecycleAction) =>
      (
        await api.asg.POST('/v2/instances/{vm_id}/record-lifecycle-action-heartbeat', {
          params: { path: { vm_id: instance.instance_id } },
          body: { lifecycle_hook_name: a.lifecycle_hook_name },
        })
      ).data!,
    { invalidate: [keys.actions], success: (_a, done) => t('action.extended', { hook: done.lifecycle_hook_name, name, time: formatTime(done.expires_at) }) },
  );
  const columns: Column<LifecycleAction>[] = [
    { key: 'hook', title: t('action.hook'), render: (a) => a.lifecycle_hook_name, sort: (a) => a.lifecycle_hook_name, nowrap: true },
    { key: 'transition', title: t('hook.transition'), render: (a) => transitionLabel(a.transition, t), sort: (a) => a.transition },
    { key: 'result', title: t('action.result'), render: (a) => <ActionResult a={a} t={t} />, sort: (a) => a.result ?? '' },
    { key: 'started', title: t('action.started'), render: (a) => formatTime(a.started_at), sort: (a) => a.started_at, nowrap: true },
    { key: 'expires', title: t('action.expires'), render: (a) => (a.result ? <Muted>—</Muted> : formatTime(a.expires_at)), sort: (a) => a.expires_at, nowrap: true },
    { key: 'completed', title: t('action.completedAt'), render: (a) => (a.completed_at ? formatTime(a.completed_at) : <Muted>—</Muted>), sort: (a) => a.completed_at, nowrap: true },
  ];
  return (
    <>
      <ResourceList
        id="instance-actions"
        compact
        rows={actions.data}
        rowId={(a) => `${a.lifecycle_hook_name}-${a.started_at}`}
        columns={columns}
        isLoading={actions.isLoading}
        error={actions.error}
        onRetry={() => actions.refetch()}
        onRefresh={() => actions.refetch()}
        emptyTitle={t('action.empty')}
        emptyBody={t('action.emptyBody')}
        defaultSort={{ key: 'started', dir: 'asc' }}
        actions={(selected) => {
          const extend = toExtend(selected);
          return (
            <>
              <Button variant="secondary" isDisabled={!waiting || (state !== 'Pending:Wait' && state !== 'Terminating:Wait') || managed} onClick={() => setComplete(true)} data-testid="action-complete">
                {t('action.complete')}
              </Button>
              <Button
                variant="secondary"
                isDisabled={!extend || heartbeat.isPending || managed}
                onClick={() =>
                  extend &&
                  heartbeat.mutateAsync(extend).catch((e) => notify.error(t('action.extendFailed', { hook: extend.lifecycle_hook_name, error: e instanceof Error ? e.message : String(e) })))
                }
                title={t(open.length > 1 && !extend ? 'action.extendSelect' : 'action.extendHelp')}
                data-testid="action-extend"
              >
                {t('action.extend')}
              </Button>
            </>
          );
        }}
      />
      {complete && <CompleteActionDialog instance={instance} name={name} onClose={() => setComplete(false)} />}
    </>
  );
}
