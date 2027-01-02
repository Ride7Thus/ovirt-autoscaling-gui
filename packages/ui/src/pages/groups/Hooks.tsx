// Lifecycle hooks of a group, like AWS: at a transition (launching: after the
// VM got its address; terminating: after the termination notice) an instance
// waits until its action is completed (CONTINUE / ABANDON) or the heartbeat
// timeout runs out (the default result applies). The message of an action
// goes to the hook's notification target; creating a hook sends a test
// notification there.
import { Alert, Button, FormSelect, FormSelectOption, TextArea, TextInput } from '@patternfly/react-core';
import { useState } from 'react';
import type { Group, LifecycleHook, LifecycleResult, Transition } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { indexBy, keys, useApiMutation, useHooks, useTargets } from '../../app/data';
import { isManaged, usable } from '../../app/managed';
import { Muted, NameLink, Tag } from '../../components/Bits';
import { ConfirmRemove, FormModal } from '../../components/Dialogs';
import { FormGroup, Radio } from '../../components/Help';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT, type T } from '../../i18n';
import { transitionLabel } from '../instances/InstanceActions';
import { targetTypeLabel } from '../targets/Targets';
import { digits, fieldError, isInt, Narrow } from './fields';

const LAUNCHING: Transition = 'autoscaling:EC2_INSTANCE_LAUNCHING';
const TERMINATING: Transition = 'autoscaling:EC2_INSTANCE_TERMINATING';
const NAME_RE = /^[A-Za-z0-9\-_/.]+$/;

/** "10 min", "90 s", "1 h 30 min" */
export function duration(seconds: number, t: T): string {
  if (seconds % 60) return t('common.seconds', { n: seconds });
  const m = seconds / 60;
  if (m < 60 || m % 60) return m >= 60 ? t('common.hoursMinutes', { h: Math.floor(m / 60), m: m % 60 }) : t('common.minutes', { n: m });
  return t('common.hours', { n: m / 60 });
}

export function HooksTab({ group }: { group: Group }) {
  const { t } = useT();
  const api = useApi();
  const hooks = useHooks(group.id);
  const managed = isManaged(group);
  const targets = useTargets();
  const byId = indexBy(targets.data);
  const [dialog, setDialog] = useState<{ kind: 'new' } | { kind: 'edit' | 'remove'; hook: LifecycleHook } | null>(null);
  const remove = useApiMutation(
    async (h: LifecycleHook) => {
      await api.asg.DELETE('/v2/lifecycle-hooks/{hook_id}', { params: { path: { hook_id: h.id } } });
    },
    { invalidate: [keys.hooks, keys.targets, keys.instances, keys.actions], success: (h) => t('hook.removed', { name: h.name }) },
  );

  const columns: Column<LifecycleHook>[] = [
    { key: 'name', title: t('common.name'), render: (h) => <b>{h.name}</b>, sort: (h) => h.name, nowrap: true },
    {
      key: 'transition',
      title: t('hook.transition'),
      render: (h) => <Tag color={h.transition === LAUNCHING ? 'blue' : 'orange'}>{transitionLabel(h.transition, t)}</Tag>,
      sort: (h) => h.transition,
      nowrap: true,
    },
    { key: 'default', title: t('hook.defaultResult'), render: (h) => <span className="asg-mono">{h.default_result}</span>, sort: (h) => h.default_result },
    { key: 'heartbeat', title: t('hook.heartbeat'), render: (h) => duration(h.heartbeat_timeout ?? 3600, t), sort: (h) => h.heartbeat_timeout, nowrap: true },
    {
      key: 'target',
      title: t('hook.target'),
      render: (h) => {
        if (!h.notification_target_id) return <Muted>{t('hook.noTarget')}</Muted>;
        const target = byId.get(h.notification_target_id);
        return target ? <NameLink to="/notification-targets">{target.name}</NameLink> : <span className="asg-mono">{h.notification_target_id}</span>;
      },
      sort: (h) => (h.notification_target_id ? byId.get(h.notification_target_id)?.name : ''),
    },
    { key: 'metadata', title: t('hook.metadata'), render: (h) => (h.notification_metadata ? <span className="asg-mono">{h.notification_metadata}</span> : <Muted>—</Muted>) },
  ];

  return (
    <>
      <ResourceList
        id="hooks"
        compact
        rows={hooks.data}
        rowId={(h) => h.id}
        columns={columns}
        isLoading={hooks.isLoading}
        error={hooks.error}
        onRetry={() => hooks.refetch()}
        onRefresh={() => {
          hooks.refetch();
          targets.refetch();
        }}
        emptyTitle={t('hook.empty')}
        emptyBody={t('hook.emptyBody')}
        defaultSort={{ key: 'transition', dir: 'asc' }}
        actions={(sel) => (
          <>
            <Button variant="secondary" isDisabled={group.marked_for_deletion || managed} onClick={() => setDialog({ kind: 'new' })} data-testid="hook-new">
              {t('common.new')}
            </Button>
            <Button variant="secondary" isDisabled={!sel || managed} onClick={() => sel && setDialog({ kind: 'edit', hook: sel })} data-testid="hook-edit">
              {t('common.edit')}
            </Button>
            <Button variant="secondary" isDisabled={!sel || managed} onClick={() => sel && setDialog({ kind: 'remove', hook: sel })} data-testid="hook-remove">
              {t('common.remove')}
            </Button>
          </>
        )}
      />
      {dialog?.kind === 'new' && <HookDialog group={group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && <HookDialog group={group} hook={dialog.hook} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'remove' && (
        <ConfirmRemove
          id="remove-hook"
          title={t('hook.removeTitle')}
          isOpen
          onClose={() => setDialog(null)}
          onConfirm={() => remove.mutateAsync(dialog.hook)}
          items={[dialog.hook.name]}
          warning={t(dialog.hook.transition === LAUNCHING ? 'hook.removeLaunching' : 'hook.removeTerminating')}
        />
      )}
    </>
  );
}

function HookDialog({ group, hook, onClose }: { group: Group; hook?: LifecycleHook; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const targets = useTargets();
  const isNew = !hook;
  const [name, setName] = useState(hook?.name ?? '');
  const [transition, setTransition] = useState<Transition>(hook?.transition ?? LAUNCHING);
  const [result, setResult] = useState<LifecycleResult>(hook?.default_result ?? 'ABANDON');
  const [heartbeat, setHeartbeat] = useState(String(hook?.heartbeat_timeout ?? 3600));
  const [target, setTarget] = useState(hook?.notification_target_id ?? '');
  const [metadata, setMetadata] = useState(hook?.notification_metadata ?? '');

  const hb = Number(heartbeat);
  const errors = {
    name: !name.trim() ? t('common.required') : !NAME_RE.test(name.trim()) ? t('hook.nameChars') : undefined,
    heartbeat: !isInt(heartbeat) || hb < 30 || hb > 7200 ? t('hook.heartbeatRange') : undefined,
    metadata: metadata.length > 1023 ? t('hook.metadataLong') : undefined,
  };
  const valid = !Object.values(errors).some(Boolean);

  const save = useApiMutation(
    async () => {
      const fields = {
        name: name.trim(),
        default_result: result,
        heartbeat_timeout: hb,
        notification_target_id: target || null,
        notification_metadata: metadata || null,
      };
      if (isNew) return (await api.asg.POST('/v2/groups/{group_id}/lifecycle-hooks', { params: { path: { group_id: group.id } }, body: { ...fields, transition } })).data!;
      return (await api.asg.PATCH('/v2/lifecycle-hooks/{hook_id}', { params: { path: { hook_id: hook.id } }, body: fields })).data!;
    },
    {
      invalidate: [keys.hooks, keys.targets],
      success: (_a, h) => (isNew && h.notification_target_id ? t('hook.createdTest', { name: h.name }) : t(isNew ? 'hook.created' : 'hook.updated', { name: h.name })),
    },
  );

  const launching = transition === LAUNCHING;
  return (
    <FormModal id="hook" title={t(isNew ? 'hook.newTitle' : 'hook.editTitle')} isOpen onClose={onClose} onSubmit={() => save.mutateAsync(undefined)} canSubmit={valid} variant="medium">
      <FormGroup label={t('common.name')} fieldId="hook-name" isRequired>
        <TextInput id="hook-name" value={name} onChange={(_e, v) => setName(v)} validated={name && errors.name ? 'error' : 'default'} autoFocus />
        {name && errors.name ? fieldError(errors.name, 'hook-name') : null}
      </FormGroup>
      <FormGroup label={t('hook.transition')} fieldId="hook-transition" role="radiogroup" isRequired>
        <Radio id="hook-launching" name="hook-transition" label={t('hook.launching')} description={t('hook.launchingHelp')} isChecked={launching} isDisabled={!isNew} onChange={() => setTransition(LAUNCHING)} />
        <Radio id="hook-terminating" name="hook-transition" label={t('hook.terminating')} description={t('hook.terminatingHelp')} isChecked={!launching} isDisabled={!isNew} onChange={() => setTransition(TERMINATING)} />
      </FormGroup>
      <FormGroup label={t('hook.heartbeatLabel')} help={t('hook.heartbeatHelp', { max: duration(Math.min(100 * (hb || 0), 48 * 3600), t) })} fieldId="hook-heartbeat" isRequired>
        <Narrow>
          <TextInput id="hook-heartbeat" value={heartbeat} onChange={(_e, v) => setHeartbeat(digits(v))} validated={errors.heartbeat ? 'error' : 'default'} />
        </Narrow>
        {errors.heartbeat && fieldError(errors.heartbeat, 'heartbeat')}
      </FormGroup>
      <FormGroup label={t('hook.defaultResult')} fieldId="hook-default" role="radiogroup" isRequired>
        <Radio id="hook-continue" name="hook-default" label="CONTINUE" description={t(launching ? 'action.continueLaunch' : 'action.continueTerminate')} isChecked={result === 'CONTINUE'} onChange={() => setResult('CONTINUE')} />
        <Radio id="hook-abandon" name="hook-default" label="ABANDON" description={t(launching ? 'action.abandonLaunch' : 'action.abandonTerminate')} isChecked={result === 'ABANDON'} onChange={() => setResult('ABANDON')} />
      </FormGroup>
      <FormGroup label={t('hook.target')} help={t(target ? 'hook.targetHelp' : 'hook.noTargetHelp')} fieldId="hook-target">
        <Narrow width={420}>
          <FormSelect id="hook-target" value={target} onChange={(_e, v) => setTarget(v)}>
            <FormSelectOption value="" label={t('hook.noTarget')} />
            {usable(targets.data, hook?.notification_target_id).map((x) => (
              <FormSelectOption key={x.id} value={x.id} label={`${x.name} (${targetTypeLabel(x.type, t)})`} />
            ))}
          </FormSelect>
        </Narrow>
      </FormGroup>
      <FormGroup label={t('hook.metadata')} help={t('hook.metadataHelp')} fieldId="hook-metadata">
        <TextArea id="hook-metadata" value={metadata} onChange={(_e, v) => setMetadata(v)} rows={2} resizeOrientation="vertical" validated={errors.metadata ? 'error' : 'default'} />
        {errors.metadata && fieldError(errors.metadata, 'metadata')}
      </FormGroup>
      {isNew && target && <Alert variant="info" isInline isPlain title={t('hook.testOnCreate')} data-testid="hook-test-info" />}
    </FormModal>
  );
}
