// Notifications of a group, like AWS PutNotificationConfiguration: which
// events of the group go to which notification target. Saving sends a test
// notification to the target.
import { Button, FormSelect, FormSelectOption } from '@patternfly/react-core';
import { useState } from 'react';
import type { Group, GroupNotification, NotificationEvent } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { indexBy, keys, useApiMutation, useGroupNotifications, useTargets } from '../../app/data';
import { formatTime } from '../../app/format';
import { isManaged, usable } from '../../app/managed';
import { NameLink, Tag } from '../../components/Bits';
import { ConfirmRemove, FormModal } from '../../components/Dialogs';
import { Checkbox, FormGroup } from '../../components/Help';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT, type T } from '../../i18n';
import type { MessageKey } from '../../i18n/en';
import { targetTypeLabel } from '../targets/Targets';
import { fieldError } from './fields';

export const EVENTS: NotificationEvent[] = [
  'autoscaling:EC2_INSTANCE_LAUNCH',
  'autoscaling:EC2_INSTANCE_LAUNCH_ERROR',
  'autoscaling:EC2_INSTANCE_TERMINATE',
  'autoscaling:EC2_INSTANCE_TERMINATE_ERROR',
  'autoscaling:EC2_INSTANCE_TERMINATION_WARNING',
  'autoscaling:EC2_INSTANCE_TERMINATION_WARNING_CANCELLED',
];

/** "Launch", "Termination warning" ... of an event name. */
export function eventLabel(e: string, t: T): string {
  return t(`event.${e.replace('autoscaling:EC2_INSTANCE_', '')}` as MessageKey);
}

const EVENT_COLOR: Record<string, 'blue' | 'red' | 'orange' | 'gold' | 'grey'> = {
  LAUNCH: 'blue',
  LAUNCH_ERROR: 'red',
  TERMINATE: 'orange',
  TERMINATE_ERROR: 'red',
  TERMINATION_WARNING: 'gold',
  TERMINATION_WARNING_CANCELLED: 'grey',
};

export function EventChips({ events }: { events: string[] }) {
  const { t } = useT();
  return (
    <span className="asg-events">
      {events.map((e) => (
        <Tag key={e} color={EVENT_COLOR[e.replace('autoscaling:EC2_INSTANCE_', '')] ?? 'grey'}>
          {eventLabel(e, t)}
        </Tag>
      ))}
    </span>
  );
}

export function NotificationsTab({ group }: { group: Group }) {
  const { t } = useT();
  const api = useApi();
  const notifications = useGroupNotifications(group.id);
  const managed = isManaged(group);
  const targets = useTargets();
  const byId = indexBy(targets.data);
  const [dialog, setDialog] = useState<{ kind: 'new' } | { kind: 'edit' | 'remove'; n: GroupNotification } | null>(null);
  const targetName = (n: GroupNotification) => byId.get(n.notification_target_id)?.name ?? n.notification_target_id;
  const remove = useApiMutation(
    async (n: GroupNotification) => {
      await api.asg.DELETE('/v2/groups/{group_id}/notifications/{target_id}', { params: { path: { group_id: group.id, target_id: n.notification_target_id } } });
    },
    { invalidate: [keys.notifications, keys.targets], success: (n) => t('notification.removed', { target: targetName(n) }) },
  );

  const columns: Column<GroupNotification>[] = [
    { key: 'target', title: t('notification.target'), render: (n) => <NameLink to="/notification-targets">{targetName(n)}</NameLink>, sort: (n) => targetName(n), nowrap: true },
    {
      key: 'type',
      title: t('target.type'),
      render: (n) => {
        const x = byId.get(n.notification_target_id);
        return x ? targetTypeLabel(x.type, t) : '';
      },
      sort: (n) => byId.get(n.notification_target_id)?.type,
      nowrap: true,
    },
    { key: 'events', title: t('notification.events'), render: (n) => <EventChips events={n.events} />, sort: (n) => n.events.length },
    { key: 'updated', title: t('common.updatedAt'), render: (n) => formatTime(n.updated_at), sort: (n) => n.updated_at, nowrap: true },
  ];

  return (
    <>
      <ResourceList
        id="notifications"
        compact
        rows={notifications.data}
        rowId={(n) => n.notification_target_id}
        columns={columns}
        isLoading={notifications.isLoading}
        error={notifications.error}
        onRetry={() => notifications.refetch()}
        onRefresh={() => {
          notifications.refetch();
          targets.refetch();
        }}
        emptyTitle={t('notification.empty')}
        emptyBody={t('notification.emptyBody')}
        defaultSort={{ key: 'target', dir: 'asc' }}
        actions={(sel) => (
          <>
            <Button variant="secondary" isDisabled={group.marked_for_deletion || managed} onClick={() => setDialog({ kind: 'new' })} data-testid="notification-new">
              {t('common.new')}
            </Button>
            <Button variant="secondary" isDisabled={!sel || managed} onClick={() => sel && setDialog({ kind: 'edit', n: sel })} data-testid="notification-edit">
              {t('common.edit')}
            </Button>
            <Button variant="secondary" isDisabled={!sel || managed} onClick={() => sel && setDialog({ kind: 'remove', n: sel })} data-testid="notification-remove">
              {t('common.remove')}
            </Button>
          </>
        )}
      />
      {dialog?.kind === 'new' && <NotificationDialog group={group} taken={(notifications.data ?? []).map((n) => n.notification_target_id)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && <NotificationDialog group={group} notification={dialog.n} taken={[]} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'remove' && (
        <ConfirmRemove id="remove-notification" title={t('notification.removeTitle')} isOpen onClose={() => setDialog(null)} onConfirm={() => remove.mutateAsync(dialog.n)} items={[targetName(dialog.n)]} />
      )}
    </>
  );
}

function NotificationDialog({ group, notification, taken, onClose }: { group: Group; notification?: GroupNotification; taken: string[]; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const targets = useTargets();
  const isNew = !notification;
  const free = usable(targets.data).filter((x) => !taken.includes(x.id));
  const [target, setTarget] = useState(notification?.notification_target_id ?? '');
  const [events, setEvents] = useState<NotificationEvent[]>(notification?.events ?? EVENTS);
  const toggle = (e: NotificationEvent, on: boolean) => setEvents((xs) => (on ? EVENTS.filter((x) => x === e || xs.includes(x)) : xs.filter((x) => x !== e)));
  const name = targets.data?.find((x) => x.id === target)?.name ?? '';

  const save = useApiMutation(
    async () =>
      (
        await api.asg.PUT('/v2/groups/{group_id}/notifications/{target_id}', {
          params: { path: { group_id: group.id, target_id: target } },
          body: { events },
        })
      ).data!,
    { invalidate: [keys.notifications, keys.targets], success: () => t('notification.saved', { target: name }) },
  );

  return (
    <FormModal
      id="notification"
      title={t(isNew ? 'notification.newTitle' : 'notification.editTitle', { group: group.name })}
      isOpen
      onClose={onClose}
      onSubmit={() => save.mutateAsync(undefined)}
      canSubmit={!!target && events.length > 0}
    >
      <FormGroup label={t('notification.target')} fieldId="notification-target" isRequired>
        <FormSelect id="notification-target" value={target} onChange={(_e, v) => setTarget(v)} isDisabled={!isNew}>
          <FormSelectOption value="" label={free.length || !isNew ? t('notification.chooseTarget') : t('notification.noTargets')} isPlaceholder isDisabled />
          {(isNew ? free : (targets.data ?? [])).map((x) => (
            <FormSelectOption key={x.id} value={x.id} label={`${x.name} (${targetTypeLabel(x.type, t)})`} />
          ))}
        </FormSelect>
        {isNew && !free.length && targets.data ? fieldError(t('notification.noTargetsHelp'), 'notification-target') : null}
      </FormGroup>
      <FormGroup label={t('notification.events')} help={t('notification.testOnSave')} fieldId="notification-events" role="group" isRequired>
        {EVENTS.map((e) => (
          <Checkbox key={e} id={`event-${e.replace('autoscaling:EC2_INSTANCE_', '').toLowerCase()}`} label={eventLabel(e, t)} description={<span className="asg-mono">{e}</span>} isChecked={events.includes(e)} onChange={(_ev, v) => toggle(e, v)} />
        ))}
        {!events.length && fieldError(t('notification.noEvents'), 'events')}
      </FormGroup>
    </FormModal>
  );
}
