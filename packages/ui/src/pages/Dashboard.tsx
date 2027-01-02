// Overview: tiles (groups, instances by lifecycle state, capacity, the
// controller), what needs attention, and the groups with their capacity.
import { Card, CardBody, CardTitle, Gallery, Grid, GridItem, List, ListItem, PageSection } from '@patternfly/react-core';
import { CheckCircleIcon, ExclamationTriangleIcon } from '@patternfly/react-icons';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage, lifecycleState, type Group, type Instance } from '@asg-ui/shared';
import { useCapabilities } from '../app/capabilities';
import { indexBy, nameOf, useAllActivities, useGroups, useInfo, useInstances, useVms } from '../app/data';
import { formatTime } from '../app/format';
import { isManaged } from '../app/managed';
import { Capacity, ModeLabel, Muted, NameLink, UpDown } from '../components/Bits';
import { NamedText } from '../components/External';
import { PageHeader } from '../components/PageHeader';
import { ResourceList } from '../components/ResourceList';
import { ErrorAlert } from '../components/States';
import { useT } from '../i18n';
import { ActivityStatus } from './groups/Activity';
import { countByState } from './groups/groupCtx';
import { GroupState } from './groups/Groups';
import { suspension } from './groups/Processes';

function Tile({ title, to, value, testId, children }: { title: string; to?: string; value: ReactNode; testId: string; children?: ReactNode }) {
  return (
    <Card className="asg-tile asg-card-accent" isCompact data-testid={testId}>
      <CardTitle>{to ? <Link to={to}>{title}</Link> : title}</CardTitle>
      <CardBody>
        <div className="asg-tile-value">{value}</div>
        {children && <div className="asg-tile-parts">{children}</div>}
      </CardBody>
    </Card>
  );
}

/** The last activities of all groups, the newest first. */
function LiveEvents({ groups, instances }: { groups: Map<string, Group>; instances: Instance[] }) {
  const { t } = useT();
  const events = useAllActivities(30);
  const there = new Set(instances.map((i) => i.instance_id));
  return (
    <Card isCompact style={{ marginTop: 16 }} data-testid="dash-events">
      <CardTitle>{t('dash.events')}</CardTitle>
      <CardBody>
        {events.data?.length ? (
          <List isPlain className="asg-live-events">
            {events.data.map((a) => {
              const g = groups.get(a.autoscaling_group_id);
              return (
                <ListItem key={a.id}>
                  <div className="asg-live-event-head">
                    <span>
                      <ActivityStatus status={a.status} /> {g && <NameLink to={`/groups/${g.id}/activity`}>{g.name}</NameLink>}
                    </span>
                    <Muted>{formatTime(a.started_at)}</Muted>
                  </div>
                  {a.instance_id && there.has(a.instance_id) ? <NameLink to={`/instances/${a.instance_id}`}>{a.description}</NameLink> : a.description}
                  {a.status_message && (
                    <div>
                      <Muted>
                        <NamedText text={a.status_message} />
                      </Muted>
                    </div>
                  )}
                </ListItem>
              );
            })}
          </List>
        ) : events.error ? (
          <Muted>{(events.error as { status?: number }).status === 404 ? t('dash.eventsOld') : errorMessage(events.error)}</Muted>
        ) : (
          events.data && <Muted>{t('dash.eventsNone')}</Muted>
        )}
      </CardBody>
    </Card>
  );
}

/** A managed group with any of the problems the list names for the other groups. */
function needsAttention(g: Group, instances: Instance[]): boolean {
  const own = instances.filter((i) => i.autoscaling_group_id === g.id);
  return (
    g.marked_for_deletion ||
    countByState(own, g.id).InService < g.desired_capacity ||
    own.some((i) => lifecycleState(i) === 'Failed' || i.placement_reason || i.health_status === 'Unhealthy')
  );
}

export function Dashboard() {
  const { t } = useT();
  const groups = useGroups();
  const instances = useInstances();
  const info = useInfo();
  const vms = useVms();
  const caps = useCapabilities();
  const byGroup = indexBy(groups.data);

  // what other services manage is their business: counted apart, only the live events show it
  const managed = (groups.data ?? []).filter(isManaged);
  const gs = (groups.data ?? []).filter((g) => !isManaged(g));
  const all = (instances.data ?? []).filter((i) => !isManaged(byGroup.get(i.autoscaling_group_id ?? '')));
  const managedTroubled = managed.filter((g) => needsAttention(g, instances.data ?? [])).length;
  const counts = countByState(all);
  const live = gs.filter((g) => !g.marked_for_deletion);
  const desired = live.reduce((a, g) => a + g.desired_capacity, 0);
  const max = live.reduce((a, g) => a + g.max_size, 0);
  const inService = live.reduce((a, g) => a + countByState(all, g.id).InService, 0);

  const attention: ReactNode[] = [];
  if (info.data && !info.data.controller.healthy) attention.push(t('dash.controllerDown'));
  for (const g of live) {
    const c = countByState(all, g.id);
    if (c.InService < g.desired_capacity)
      attention.push(
        <>
          <NameLink to={`/groups/${g.id}`}>{g.name}</NameLink>: {t('dash.belowDesired', { n: c.InService, desired: g.desired_capacity, pending: c.Pending })}
        </>,
      );
  }
  for (const i of all.filter((x) => lifecycleState(x) === 'Failed'))
    attention.push(
      <>
        <NameLink to={`/instances/${i.instance_id}`}>{nameOf(i, vms.byId, byGroup)}</NameLink>: {t('dash.failed', { status: i.status })}
      </>,
    );
  for (const i of all.filter((x) => x.placement_reason))
    attention.push(
      <>
        <NameLink to={`/instances/${i.instance_id}`}>{nameOf(i, vms.byId, byGroup)}</NameLink>: {t('dash.waitsForHost')}
      </>,
    );
  for (const i of all.filter((x) => x.health_status === 'Unhealthy' && lifecycleState(x) !== 'Failed'))
    attention.push(
      <>
        <NameLink to={`/instances/${i.instance_id}`}>{nameOf(i, vms.byId, byGroup)}</NameLink>: <NamedText text={t(suspension(byGroup.get(i.autoscaling_group_id ?? ''), 'ReplaceUnhealthy') ? 'dash.unhealthyKept' : 'dash.unhealthy', { reason: i.health_status_reason ?? '—' })} />
      </>,
    );
  for (const g of gs.filter((x) => x.marked_for_deletion))
    attention.push(
      <>
        <NameLink to={`/groups/${g.id}`}>{g.name}</NameLink>: {t('dash.deleting', { n: all.filter((i) => i.autoscaling_group_id === g.id).length })}
      </>,
    );
  if (managedTroubled) attention.push(<span data-testid="attention-managed">{t('dash.managedAttention', { n: managedTroubled })}</span>);

  const error = groups.error ?? instances.error;
  return (
    <>
      <PageHeader title={t('nav.dashboard')} crumbs={[{ label: t('nav.dashboard') }]} />
      <PageSection>
        {error != null && !groups.data ? (
          <ErrorAlert error={error} onRetry={() => (groups.refetch(), instances.refetch())} />
        ) : (
          <Grid hasGutter>
            <GridItem span={12}>
              <Gallery hasGutter minWidths={{ default: '220px' }}>
                <Tile title={t('nav.groups')} to="/groups" value={gs.length} testId="tile-groups">
                  <span>
                    {t('group.modeMetrics')}: <b>{live.filter((g) => g.scaling_mode === 'metrics').length}</b>
                  </span>
                  <span>
                    {t('group.modeManual')}: <b>{live.filter((g) => g.scaling_mode === 'manual').length}</b>
                  </span>
                  <span>
                    {t('group.deleting')}: <b>{gs.length - live.length}</b>
                  </span>
                  {managed.length > 0 && (
                    <span data-testid="tile-groups-managed">
                      {t('dash.managed')}: <b>{managed.length}</b>
                    </span>
                  )}
                </Tile>
                <Tile title={t('nav.instances')} to="/instances" value={all.length} testId="tile-instances">
                  <span>
                    {t('lifecycle.InService')}: <b>{counts.InService}</b>
                  </span>
                  <span>
                    {t('lifecycle.Pending')}: <b>{counts.Pending}</b>
                  </span>
                  <span>
                    {t('lifecycle.Standby')}: <b>{counts.Standby}</b>
                  </span>
                  <span>
                    {t('lifecycle.Terminating')}: <b>{counts.Terminating}</b>
                  </span>
                  <span>
                    {t('lifecycle.Failed')}: <b>{counts.Failed}</b>
                  </span>
                </Tile>
                <Tile title={t('group.capacity')} value={<Capacity inService={inService} desired={desired} max={max} testId="tile-capacity-value" />} testId="tile-capacity">
                  <span>
                    {t('group.desired')}: <b>{desired}</b>
                  </span>
                  <span>
                    {t('dash.maxTotal')}: <b>{max}</b>
                  </span>
                </Tile>
                <Tile
                  title={t('dash.controller')}
                  to="/service"
                  testId="tile-controller"
                  value={
                    info.data ? (
                      <span style={{ fontSize: 20 }}>
                        <UpDown up={info.data.controller.healthy} /> {t(info.data.controller.healthy ? 'service.healthy' : 'service.unhealthy')}
                      </span>
                    ) : (
                      '—'
                    )
                  }
                >
                  {info.data && (
                    <>
                      <span>
                        {t('service.metricsSource')}: <b>{info.data.metrics_source}</b>
                      </span>
                      <span>
                        {t('service.version')}: <b>{info.data.version}</b>
                      </span>
                    </>
                  )}
                </Tile>
              </Gallery>
            </GridItem>
            <GridItem lg={8} md={12}>
              <Card isCompact data-testid="dash-groups">
                <CardTitle>{t('nav.groups')}</CardTitle>
                <CardBody>
                  <ResourceList
                    id="dash-groups"
                    compact
                    rows={groups.data && gs}
                    rowId={(g) => g.id}
                    isLoading={groups.isLoading}
                    emptyTitle={t('group.empty')}
                    defaultSort={{ key: 'name', dir: 'asc' }}
                    columns={[
                      { key: 'name', title: t('common.name'), render: (g) => <NameLink to={`/groups/${g.id}`}>{g.name}</NameLink>, sort: (g) => g.name, nowrap: true },
                      { key: 'state', title: t('common.status'), render: (g) => <GroupState group={g} /> },
                      { key: 'mode', title: t('group.mode'), render: (g) => <ModeLabel mode={g.scaling_mode} /> },
                      {
                        key: 'capacity',
                        title: t('group.capacity'),
                        render: (g) => <Capacity inService={countByState(all, g.id).InService} desired={g.desired_capacity} max={g.max_size} />,
                        sort: (g) => countByState(all, g.id).InService / Math.max(g.desired_capacity, 1),
                      },
                      { key: 'pending', title: t('lifecycle.Pending'), render: (g) => countByState(all, g.id).Pending, sort: (g) => countByState(all, g.id).Pending },
                      { key: 'failed', title: t('lifecycle.Failed'), render: (g) => countByState(all, g.id).Failed, sort: (g) => countByState(all, g.id).Failed },
                    ]}
                  />
                </CardBody>
              </Card>
            </GridItem>
            <GridItem lg={4} md={12}>
              <Card isCompact data-testid="dash-attention">
                <CardTitle>{t('dash.attention')}</CardTitle>
                <CardBody>
                  {attention.length ? (
                    <List isPlain className="asg-warnings">
                      {attention.map((a, i) => (
                        <ListItem key={i} icon={<ExclamationTriangleIcon className="asg-status-warn" />}>
                          {/* one flex item: a long text wraps instead of splitting into columns */}
                          <span>{a}</span>
                        </ListItem>
                      ))}
                    </List>
                  ) : (
                    <span>
                      <CheckCircleIcon className="asg-status-up" /> {t('dash.allGood')}
                    </span>
                  )}
                </CardBody>
              </Card>
              <LiveEvents groups={byGroup} instances={instances.data ?? []} />
              {caps.data && (
                <div className="asg-app-version asg-muted" data-testid="app-version">
                  {t('service.uiVersion', { version: caps.data.version, commit: caps.data.build.commit, date: formatTime(caps.data.build.date) })}
                </div>
              )}
            </GridItem>
          </Grid>
        )}
      </PageSection>
    </>
  );
}
