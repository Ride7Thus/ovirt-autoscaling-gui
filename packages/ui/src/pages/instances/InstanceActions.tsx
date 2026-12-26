// What can be done with one instance besides Terminate:
//   Detach (POST .../detach, like AWS DetachInstances): the VM keeps running
//     in oVirt but leaves the group; only an instance in service
//   Scale-in protection (POST .../set-protection, like AWS SetInstanceProtection)
//   Complete lifecycle action (POST .../complete-lifecycle-action, like AWS
//     CompleteLifecycleAction by instance id) for an instance waiting for hooks
// The toolbar is shared by the instance lists and the instance page.
import { Alert, Button, Checkbox, FormGroup, FormSelect, FormSelectOption, Radio } from '@patternfly/react-core';
import { useState } from 'react';
import { isLeaving, lifecycleState, type Group, type Instance, type LifecycleAction, type LifecycleResult } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, nameOf, useApiMutation, useInstanceActions } from '../../app/data';
import { formatTime } from '../../app/format';
import { Muted, Tag } from '../../components/Bits';
import { FormModal } from '../../components/Dialogs';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT, type T } from '../../i18n';
import type { MessageKey } from '../../i18n/en';
import { fieldHelp, Narrow } from '../groups/fields';
import type { InstanceCtx } from './instanceColumns';
import { TerminateDialog } from './TerminateDialog';

type Dialog = 'terminate' | 'detach' | 'protection';

/** Terminate, Detach and Scale-in protection for the selected instance, and their dialogs. */
export function InstanceToolbar({ instance, ctx }: { instance: Instance | undefined; ctx: InstanceCtx }) {
  const { t } = useT();
  const [dialog, setDialog] = useState<{ kind: Dialog; instance: Instance } | null>(null);
  const i = instance;
  const state = i ? lifecycleState(i) : undefined;
  const group = (x: Instance) => (x.autoscaling_group_id ? ctx.groups.get(x.autoscaling_group_id) : undefined);
  const open = (kind: Dialog) => i && setDialog({ kind, instance: i });
  return (
    <>
      <Button variant="secondary" isDisabled={!i || isLeaving(i)} onClick={() => open('terminate')} data-testid="action-terminate">
        {t('instance.terminate')}
      </Button>
      <Button variant="secondary" isDisabled={!i || state !== 'InService' || !i.autoscaling_group_id} onClick={() => open('detach')} data-testid="action-detach">
        {t('instance.detach')}
      </Button>
      <Button variant="secondary" isDisabled={!i || !i.autoscaling_group_id || isLeaving(i)} onClick={() => open('protection')} data-testid="action-protection">
        {t('instance.protection')}
      </Button>
      {dialog?.kind === 'terminate' && <TerminateDialog instance={dialog.instance} name={nameOf(dialog.instance, ctx.vms, ctx.groups)} group={group(dialog.instance)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'detach' && <DetachDialog instance={dialog.instance} name={nameOf(dialog.instance, ctx.vms, ctx.groups)} group={group(dialog.instance)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'protection' && <ProtectionDialog instance={dialog.instance} name={nameOf(dialog.instance, ctx.vms, ctx.groups)} onClose={() => setDialog(null)} />}
    </>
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
      <FormGroup label={t('action.hook')} fieldId="complete-hook" isRequired>
        <Narrow width={320}>
          <FormSelect id="complete-hook" value={chosen} onChange={(_e, v) => setHook(v)} isDisabled={waiting.length < 2}>
            {!waiting.length && <FormSelectOption value="" label={actions.isLoading ? t('common.loading') : t('action.noneOpen')} isPlaceholder isDisabled />}
            {waiting.map((a) => (
              <FormSelectOption key={a.lifecycle_hook_name} value={a.lifecycle_hook_name} label={a.lifecycle_hook_name} />
            ))}
          </FormSelect>
        </Narrow>
        {waiting.length > 1 && fieldHelp(t('action.severalHelp', { n: waiting.length }))}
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
export function InstanceActionsTab({ instance, name }: { instance: Instance; name: string }) {
  const { t } = useT();
  const actions = useInstanceActions(instance.instance_id);
  const [complete, setComplete] = useState(false);
  const state = lifecycleState(instance);
  const waiting = (actions.data ?? []).some((a) => !a.result);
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
        actions={() => (
          <Button variant="secondary" isDisabled={!waiting || (state !== 'Pending:Wait' && state !== 'Terminating:Wait')} onClick={() => setComplete(true)} data-testid="action-complete">
            {t('action.complete')}
          </Button>
        )}
      />
      {complete && <CompleteActionDialog instance={instance} name={name} onClose={() => setComplete(false)} />}
    </>
  );
}
