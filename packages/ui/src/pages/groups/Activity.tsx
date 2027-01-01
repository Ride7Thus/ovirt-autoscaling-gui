// Activity of a group, like AWS scaling activities: launches, terminations and
// detaches of its instances with their cause and outcome, newest first. The
// service keeps them for [CONTROLLER] activity-retention-days.
import type { Activity, Group } from '@asg-ui/shared';
import { useActivities } from '../../app/data';
import { formatTime } from '../../app/format';
import { Muted, NameLink, Tag } from '../../components/Bits';
import { NamedText } from '../../components/External';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT, type T } from '../../i18n';

const STATUS_COLOR: Record<Activity['status'], 'blue' | 'green' | 'red' | 'grey'> = {
  InProgress: 'blue',
  Successful: 'green',
  Failed: 'red',
  Cancelled: 'grey',
};

function statusLabel(s: Activity['status'], t: T) {
  return t(`activity.status.${s}`);
}

export function ActivityStatus({ status }: { status: Activity['status'] }) {
  const { t } = useT();
  return (
    <span data-activity-status={status}>
      <Tag color={STATUS_COLOR[status]}>{statusLabel(status, t)}</Tag>
    </span>
  );
}

export function ActivityTab({ group }: { group: Group }) {
  const { t } = useT();
  const activities = useActivities(group.id);
  const columns: Column<Activity>[] = [
    {
      key: 'status',
      title: t('common.status'),
      render: (a) => <ActivityStatus status={a.status} />,
      sort: (a) => a.status,
      nowrap: true,
    },
    { key: 'activity', title: t('activity.activity'), render: (a) => t(`activity.kind.${a.activity}`), sort: (a) => a.activity, nowrap: true },
    {
      key: 'description',
      title: t('common.description'),
      render: (a) => (a.instance_id && a.activity !== 'detach' ? <NameLink to={`/instances/${a.instance_id}`}>{a.description}</NameLink> : a.description),
      sort: (a) => a.description,
    },
    {
      key: 'cause',
      title: t('activity.cause'),
      render: (a) => (
        <span>
          {a.cause ? <NamedText text={a.cause} /> : <Muted>—</Muted>}
          {a.status_message && (
            <>
              <br />
              <Muted>
                <NamedText text={a.status_message} />
              </Muted>
            </>
          )}
        </span>
      ),
    },
    { key: 'started', title: t('activity.started'), render: (a) => formatTime(a.started_at), sort: (a) => a.started_at, nowrap: true },
    { key: 'ended', title: t('activity.ended'), render: (a) => (a.ended_at ? formatTime(a.ended_at) : <Muted>—</Muted>), sort: (a) => a.ended_at ?? '9999', nowrap: true },
  ];

  return (
    <ResourceList
      id="activities"
      compact
      rows={activities.data}
      rowId={(a) => a.id}
      columns={columns}
      isLoading={activities.isLoading}
      error={activities.error}
      onRetry={() => activities.refetch()}
      onRefresh={() => activities.refetch()}
      searchText={(a) => `${a.description} ${a.cause ?? ''} ${a.status_message ?? ''} ${statusLabel(a.status, t)}`}
      emptyTitle={t('activity.empty')}
      emptyBody={t('activity.emptyBody')}
      defaultSort={{ key: 'started', dir: 'desc' }}
    />
  );
}
