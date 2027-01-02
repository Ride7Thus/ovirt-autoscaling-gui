import { Alert, Button, Stack, StackItem } from '@patternfly/react-core';
import { useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { instanceName } from '@asg-ui/shared';
import { useGroup, useGroupAffinityGroups, useGroupBalancers, useGroupInstances, useGroupNotifications, useGroupVnicProfiles, useHooks, useLaunchVersion, useLoadBalancers, usePolicies, useRefreshes } from '../../app/data';
import { DEFAULT_VERSION, formatTime, isRefreshActive, lifetimeText, profileLabel, refLabel, sizeSummary } from '../../app/format';
import { isManaged } from '../../app/managed';
import { Capacity, ModeLabel, Mono, Muted, NameLink, TagChips, YesNo } from '../../components/Bits';
import { DetailsPage, Fields } from '../../components/Details';
import { ResourceList } from '../../components/ResourceList';
import { useT } from '../../i18n';
import { instanceColumns, instanceSearchText } from '../instances/instanceColumns';
import { useInstanceCtx } from '../instances/Instances';
import { TemplateLink, useVersionCtx } from '../launch/versionView';
import { InstanceToolbar } from '../instances/InstanceActions';
import { ActivityTab } from './Activity';
import { CapacityDialog } from './CapacityDialog';
import { NotificationsTab } from './GroupNotifications';
import { duration, HooksTab } from './Hooks';
import { GroupDialog, maintenanceText } from './GroupDialog';
import { GroupAffinityView } from './GroupAffinity';
import { GroupNics, GroupProfiles } from './GroupNetworks';
import { countByState, useGroupContext } from './groupCtx';
import { GroupState, RemoveGroupDialog } from './Groups';
import { BalancerStateLabel } from './GroupBalancer';
import { LoadBalancingTab } from './LoadBalancing';
import { PoliciesTab } from './Policies';
import { ProcessesDialog, SuspendedProcesses } from './Processes';
import { RefreshStatusLabel, RefreshTab } from './Refresh';

export function GroupDetails() {
  const { t } = useT();
  const { id } = useParams();
  const navigate = useNavigate();
  const group = useGroup(id);
  const instances = useGroupInstances(id);
  const policies = usePolicies(id);
  const gctx = useGroupContext();
  const ictx = useInstanceCtx();
  const [dialog, setDialog] = useState<'edit' | 'capacity' | 'processes' | 'remove' | null>(null);
  const hooks = useHooks(id);
  const notifications = useGroupNotifications(id);
  const loadBalancers = useLoadBalancers(id);
  const balancer = useGroupBalancers(id).data?.find((x) => x.current);
  const refreshes = useRefreshes(id);
  const activeRefresh = refreshes.data?.find(isRefreshActive);
  const affinityGroups = useGroupAffinityGroups(id);
  const vnicProfiles = useGroupVnicProfiles(id);
  const former = new Set((vnicProfiles.data ?? []).filter((p) => !p.current && p.vnic_profile_id).map((p) => p.vnic_profile_id!));

  const g = group.data;
  const counts = countByState(instances.data);
  const total = instances.data?.length ?? 0;
  const title = g?.name ?? id;
  const lt = g ? gctx.launchTemplateById.get(g.launch_template_id) : undefined;
  const launched = useLaunchVersion(g?.launch_template_id, g?.launch_template_version ?? DEFAULT_VERSION);
  const vctx = useVersionCtx();
  const v = launched.data;
  const profile = g ? gctx.profileById.get(g.cluster_configuration_profile_id) : undefined;

  const general = g && (
    <Stack hasGutter>
      {g.marked_for_deletion && (
        <StackItem>
          <Alert variant="warning" isInline title={t('group.deletingNotice', { n: total })} data-testid="group-deleting" />
        </StackItem>
      )}
      <StackItem>
        <Fields
          items={[
            [t('common.name'), g.name],
            [t('common.id'), <Mono key="id">{g.id}</Mono>],
            [t('common.status'), <GroupState key="st" group={g} />],
            [t('group.mode'), <ModeLabel key="mode" mode={g.scaling_mode} />],
            [t('group.capacity'), <Capacity key="cap" inService={counts.InService} desired={g.desired_capacity} max={g.max_size} testId="group-capacity" />],
            [t('group.sizes'), t('group.sizesValue', { min: g.min_size, desired: g.desired_capacity, max: g.max_size })],
            [
              t('group.instanceStates'),
              t('group.instanceStatesValue', { pending: counts.Pending, standby: counts.Standby, terminating: counts.Terminating, failed: counts.Failed }),
            ],
            [
              t('group.launchTemplate'),
              lt ? (
                <NameLink key="lt" to={`/launch-templates/${lt.id}`} testId="group-lt">
                  {lt.name}
                </NameLink>
              ) : (
                <Mono key="lt">{g.launch_template_id}</Mono>
              ),
            ],
            [t('group.launchVersion'), <span key="ver" data-testid="group-version">{refLabel(lt, g.launch_template_version, t)}</span>],
            [
              t('group.vmSize'),
              v ? (
                <span key="size" data-testid="group-size">
                  {sizeSummary(v, vctx.templates.get(v.template_id), v.instance_type_id ? vctx.catalog.get(v.instance_type_id) : undefined, t)}
                </span>
              ) : (
                <Muted key="size">—</Muted>
              ),
            ],
            [t('lt.template'), v ? <TemplateLink key="tpl" templates={vctx.templates} id={v.template_id} /> : <Muted key="tpl">—</Muted>],
            [t('group.networks'), <GroupNics key="nets" group={g} />],
            ...(g.network_interfaces?.length || vnicProfiles.data?.length ? [[t('group.vnicProfiles'), <GroupProfiles key="vp" profiles={vnicProfiles.data} />] as [string, ReactNode]] : []),
            [t('group.affinity'), <GroupAffinityView key="aff" group={g} kept={affinityGroups.data} />],
            ...(g.load_balancer
              ? [
                  [
                    t('lb.loadBalancer'),
                    <NameLink key="lb" to={`/groups/${g.id}/load-balancing`} testId="group-balancer">
                      <BalancerStateLabel balancer={balancer} /> {balancer?.vip_address}
                    </NameLink>,
                  ] as [string, ReactNode],
                ]
              : []),
            [t('group.profile'), profile ? profileLabel(profile, t) : <Mono key="p">{g.cluster_configuration_profile_id}</Mono>],
            [t('group.naming'), <span key="n">
              <Mono>{g.naming_template}</Mono> <Muted>{t('group.namingExample', { example: instanceName(g.naming_template, '000000-3f9a2c') })}</Muted>
            </span>],
            [
              t('group.notice'),
              <span key="notice" data-testid="group-notice">
                {g.termination_notice_seconds ? duration(g.termination_notice_seconds, t) : t('group.noticeOff')}
              </span>,
            ],
            [t('group.protectNew'), <YesNo key="protect" value={g.new_instances_protected_from_scale_in} />],
            [
              t('group.healthCheck'),
              <span key="hc" data-testid="group-health-check">
                {t(g.health_check_type === 'lb' ? 'group.healthCheckLb' : 'group.healthCheckOvirt')}, {t('group.graceValue', { grace: duration(g.health_check_grace_period ?? 300, t) })}
              </span>,
            ],
            [t('processes.label'), <SuspendedProcesses key="sp" group={g} />],
            [t('group.maintenance'), <span key="mp" data-testid="group-maintenance">{maintenanceText(g, t)}</span>],
            [
              t('group.lifetime'),
              <span key="lt" data-testid="group-lifetime">
                {g.max_instance_lifetime ? lifetimeText(g.max_instance_lifetime, t) : t('group.lifetimeNone')}
              </span>,
            ],
            [
              t('group.refresh'),
              activeRefresh ? (
                <NameLink key="rf" to={`/groups/${g.id}/instance-refresh`} testId="group-refresh">
                  <RefreshStatusLabel status={activeRefresh.status} /> {t('refresh.percent', { n: activeRefresh.percentage_complete })}
                </NameLink>
              ) : (
                <Muted key="rf">{t('group.refreshNone')}</Muted>
              ),
            ],
            [t('group.softScaleDown'), <YesNo key="soft" value={g.soft_scale_down_enabled} />],
            [t('group.tags'), <TagChips key="tags" tags={g.tags} />],
            [t('common.createdAt'), formatTime(g.created_at)],
            [t('common.updatedAt'), formatTime(g.updated_at)],
          ]}
        />
      </StackItem>
    </Stack>
  );

  const instancesTab = (
    <ResourceList
      id="group-instances"
      compact
      rows={instances.data}
      rowId={(i) => i.instance_id}
      columns={instanceColumns({ ...ictx, formerProfiles: former }, t, ['state', 'name', 'version', 'vm', 'host', 'removal', 'created', 'inService'])}
      isLoading={instances.isLoading}
      error={instances.error}
      onRetry={() => instances.refetch()}
      onRefresh={() => {
        instances.refetch();
        ictx.vmsQuery.refetch();
      }}
      searchText={(i) => instanceSearchText(i, ictx, t)}
      emptyTitle={t('instance.emptyGroup')}
      defaultSort={{ key: 'name', dir: 'asc' }}
      actions={(sel) => <InstanceToolbar instance={sel} ctx={ictx} />}
    />
  );

  const off = !g || g.marked_for_deletion || isManaged(g);
  return (
    <>
      <DetailsPage
        basePath={`/groups/${id}`}
        title={title}
        crumbs={[{ label: t('nav.groups'), to: '/groups' }, { label: String(title) }]}
        isLoading={group.isLoading}
        error={group.error && (group.error as { status?: number }).status !== 404 ? group.error : undefined}
        notFound={!g}
        operator={g?.operator}
        actions={
          <>
            <Button variant="secondary" isDisabled={off} onClick={() => setDialog('edit')} data-testid="action-edit">
              {t('common.edit')}
            </Button>{' '}
            <Button variant="secondary" isDisabled={off} onClick={() => setDialog('capacity')} data-testid="action-capacity">
              {t('group.setCapacity')}
            </Button>{' '}
            <Button variant="secondary" isDisabled={off} onClick={() => setDialog('processes')} data-testid="action-processes">
              {t('processes.action')}
            </Button>{' '}
            <Button variant="secondary" isDisabled={!g || isManaged(g)} onClick={() => setDialog('remove')} data-testid="action-remove">
              {t('common.remove')}
            </Button>
          </>
        }
        tabs={
          g
            ? [
                { key: 'general', title: t('common.general'), content: general },
                { key: 'instances', title: `${t('group.tabInstances')} (${total})`, content: instancesTab },
                { key: 'policies', title: `${t('group.tabPolicies')} (${policies.data?.length ?? 0})`, content: <PoliciesTab group={g} /> },
                { key: 'lifecycle-hooks', title: `${t('group.tabHooks')} (${hooks.data?.length ?? 0})`, content: <HooksTab group={g} /> },
                { key: 'notifications', title: `${t('group.tabNotifications')} (${notifications.data?.length ?? 0})`, content: <NotificationsTab group={g} /> },
                { key: 'load-balancing', title: `${t('group.tabLoadBalancing')} (${loadBalancers.data?.length ?? 0})`, content: <LoadBalancingTab group={g} /> },
                { key: 'instance-refresh', title: t('group.tabRefresh'), content: <RefreshTab group={g} /> },
                { key: 'activity', title: t('group.tabActivity'), content: <ActivityTab group={g} /> },
              ]
            : []
        }
      />
      {g && dialog === 'edit' && <GroupDialog group={g} onClose={() => setDialog(null)} />}
      {g && dialog === 'capacity' && <CapacityDialog group={g} inService={counts.InService} onClose={() => setDialog(null)} />}
      {g && dialog === 'processes' && <ProcessesDialog group={g} onClose={() => setDialog(null)} />}
      {g && dialog === 'remove' && <RemoveGroupDialog group={g} instances={total} onClose={() => setDialog(null)} onDone={() => navigate('/groups')} />}
    </>
  );
}
